# worker 报告：性能基线 M0 dev/生产分项内存 CPU 对照测量

- 任务：task_1797381368319_15
- worker 自报：模型 glm-5.3-flash，通道 dsh
- 开工时间：2026-12-16 08:30 前后（接手即续测）；测量完成：2026-12-16 09:09 +0800
- 开工现场：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797381368319_15/worktree`；`git rev-parse --abbrev-ref HEAD` = `stratix/task_1797381368319_15`（HEAD `67950efa` = origin/master 最新）
- steer：**未收到**（全程无人工介入/改向）
- 纪律自检：零代码改动（新增文件全部位于 `reports/perf/` 与 `reports/weak-model/`）；未 commit/push/开 PR；测量进程全部清理并复核零残留。

## 任务理解

按任务原文完成 dev/生产分项的内存与 CPU 对照测量（R1 dev gateway+vite、R2 electron、R3 生产 gateway、R4 dev:backend/nodemon），空载稳态，T0/T1 双采样间隔 30s，产出基线报告与原始数据。

## 执行过程（按序，含关键命令与输出摘录）

### 1. 准备与脚本（接手前已完成部分）
- `reports/perf/raw/snapshot.sh`（采样器：ps %cpu/time + /proc status + smaps_rollup）
- `reports/perf/raw/vite.perf.config.ts`（包装配置，本轮重写：cacheDir→/tmp、watch.ignored 追加 reports/execution/temp）
- 四个自包含测量脚本 `r1..r4-measure.sh`（沙箱按 bash 命令回收进程 ⇒ 每口径必须单作业闭环：启动→就绪→预热→T0→30s→T1→清理→复核）

### 2. R1（dev gateway tsx 直跑 + vite dev）— 两轮，第二轮成功
- 首轮 gateway 启动即败：`STRATIX_DATA_DIR must be an absolute path`（runtime-paths.ts:40 硬校验，日志在 `logs/gateway-dev.stdout.log`）；同轮 vite 被 mise 在 reports/ 下的 trusted-configs 符号链接环拖崩：`ELOOP: too many symbolic links encountered`（日志在 `logs/vite-dev.stdout.log`），RSS 冲到 1.83G——该轮数据全部作废。
- 对策：ENVDIR 改绝对路径 + 运行时写入全挪 `/tmp/stratix-perf-m0` + vite watch 排除三条追加。
- 二轮完整成功，关键原始数字（`r1-t0.txt`/`r1-t1.txt`）：
  - gateway pid 10：T0/T1 VmRSS 均 68344 kB，PSS 23456/20614，%CPU 1.1/0.5，CPU time 均 00:00:00
  - vite pid 11：T0 VmRSS 232148 / T1 232272，PSS 182234/178722，%CPU 9.5/4.2，time 2s→2s；HWM 324788
  - 残留复核 `(zero leftovers)`

### 3. R2（electron + 同栈 gateway/vite）— 两轮，第二轮成功
- 首轮失败，根因两条（取证于 diag 作业 `r2-diag.sh` 输出）：
  1. 只读 node_modules 里 electron 包缺二进制：`require('electron')` 抛 `Electron failed to install correctly...`；网络探测 github/代理/npmmirror 均 200 → 从官方 release 下载 `electron-v33.4.11-linux-x64.zip` 解到 /tmp，`ELECTRON_OVERRIDE_DIST_PATH` 注入（包启动器 index.js 原生支持，零仓库写入）。
  2. CDP 就绪探测 `grep '"type":"page"'` 撞上 pretty-print（带空格）永不匹配；diag 显示 electron 活着、CDP 有 page、日志含 `[Electron] Loading from Vite dev server (env): http://127.0.0.1:7523/` → 探测改 grep `webSocketDebuggerUrl`。
- diag 另证 bwrap `/tmp` 跨 bash 调用清空 ⇒ 作业必须自包含（含重新下载二进制的分支）。
- 二轮成功（`r2-t0.txt`/`r2-t1.txt`）：electron 主 pid 568 RSS 230716/220248，PSS 156006/145481，47 线程；gateway 70904/70904；vite 268524/207652；子进程×4（GPU/utility/renderer）RSS 合计 263528/263716。
- 收尾瑕疵（如实记录）：T1 后 pkill TERM 给 electron 1s 宽限不足（electron 走优雅退出，日志见 `[Electron] Shutting down...`/`Tailscale stopped`），复核时主进程尚在 → 下一命令前置检查时已自行退净（最终 pgrep 全零），无人工杀进程需要。

### 4. R3（生产 gateway）— 一次成功
- `npm run build` 全程 ≈64s（vite build 9.12s + fx 烘焙 24 atlas），`node dist/stratix-gateway/index.js` 就绪 <1s。
- 数据（`r3-t0.txt`/`r3-t1.txt`）：pid 1567 RSS 181704/181784，PSS 136079/130256，%CPU 4.4/1.8，HWM 217576。生产比 dev tsx 直跑高 110.7 MiB（≈2.7×），实测事实，成因归 M1。

### 5. R4（dev:backend = nodemon→tsx）— 两轮，第二轮成功
- 首轮缺陷：`pgrep -f 'tsx src/stratix-gateway'` 把 nodemon 父进程误当子进程（其 args 含 `--exec tsx src/…`，pid 1922 双重命中，真正的 tsx 子进程未采样）。
- 修正 pattern（父 `.bin/nodemon` / 子 `(\.bin/tsx|tsx/dist/cli\.mjs) src/stratix-gateway`）重测（`r4-t0.txt`/`r4-t1.txt`/`r4-rerun.log`）：
  - nodemon 父 pid 43：RSS 75468/75468，PSS 26824/26225
  - tsx 子 pid 55：RSS 72820/72820，PSS 24242/23653
  - 附带进程树：`npm run dev:backend`(1889) → nodemon(1922/43) → tsx(55)，npm 父 RSS 75116
  - 残留复核 `(zero leftovers)`

### 6. 报告与收尾
- `reports/perf/baseline-2026-12-16.md`（对照表/方法/事故记录/未测清单/环境差异声明）
- 最终残留复核（安全正则 `electr[o]n --config|tsx/[d]ist|vite/[b]in|nodemo[n]|dist/stratix-gatew[a]y`）= 0 进程（输出里仅匹配到本次检查命令自身所在的 bwrap/bash，非被测进程）
- 原始工件清单：`raw/r{1..4}-t{0,1}.txt`、`raw/r4-rerun.log`、`raw/r{1..4}-measure.sh`、`raw/r2-diag.sh`、`raw/snapshot.sh`、`raw/vite.perf.config.ts`、`raw/logs/*.stdout.log`（9 个）

## 环境踩坑备忘（供后续 worker 复用）
1. bwrap 沙箱：跨 bash 命令**进程被回收**，且 **/tmp 会被清空** ⇒ 一切有状态作业必须单次调用内自包含闭环。
2. `pkill -f <pattern>` 会匹配到调用 shell 自身命令行导致自杀（exit 137）——复核/清理一律用 `[x]` 方括号技巧。
3. ps/pgrep 的 comm 列在 node 23 下显示 `MainThread`，进程识别只能靠 args 细节；父子同 cmdline 时必须按 `.bin/` 前缀等最小差异切分。
4. mise 每次调用打 `WARN tracking config ... Read-only file system` 噪音，读日志时 `grep -v "mise WARN"`。
5. electron 优雅退出耗时 >1s，清理后复核窗口要留够（或直接 KILL 保底）。
