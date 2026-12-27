# 双 renderer 查证：**多余进程（`main.ts:501` 误触发缺陷面）**，非固有架构开销

- 任务：task_1798333049622_1（试锋 / DSH 通道）
- 日期：2026-12-27
- 问题：生产桌面 electron 出现**两个 renderer 进程**（旧基线证据 pid 266/444，RSS 312.5+239.8 MiB）——是「多余进程」还是「固有架构 / 测量伪影」？

## 0. 开工取证（派单硬要求）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798333049622_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798333049622_1
$ git rev-parse --short HEAD
cb7d1327
```

## 1. 结论（verdict）

| 项 | 判定 |
| --- | --- |
| 双 renderer 是否多余进程 | **是**——DevTools 窗口被端口扫描误触发强开；生产形态本应单 renderer |
| 是否固有架构开销 | **否**——真生产形态（网关 7724）只有 1 个 renderer |
| 是否测量伪影 | **部分是**——perf 驱动（GW_PORT=7524）撞口是伪影；但**网关缺省端口本身就是 7524**（见 C3 修正），生产裸跑也会撞口 ⇒ 缺陷面成立 |
| 处置 | **改 world 仓 `src/electron/main.ts`：删 `:501 openDevTools()` 一行**（最小削减，已实验验证 -336 MiB）；world 仓不可直写 ⇒ 已走 `.stratix-scratch/contract-question.json` blocking 提问通道 |

## 2. 判定链（每条：代码证据 → 实证）

### C1 主进程只有一个 BrowserWindow（单窗口架构）

`src/electron/main.ts`（正本在 world 仓，本 worktree 无 `src/electron/**`，`git ls-files | grep src/electron` = 0）：

```
436: function createWindow() {
437:   mainWindow = new BrowserWindow({
```

全文仅此一处 `new BrowserWindow`；调用点 `1628: app.whenReady().then(...)` 与 `1640: app.on('activate', ...)`（兜底）；`1650: app.on('window-all-closed', ...)` → `1653: app.quit()`（非 darwin）。无隐藏窗口、无第二个 BrowserWindow 路径；前端零 iframe/webview/service worker。⇒ **第二个 renderer 只能来自 webContents 级**（DevTools / webview），候选只剩 `openDevTools()`。

### C2 `openDevTools()` 只在端口扫描分支；扫描表含 7524

```
280: const DEV_PORTS = [7523, 7524, 7525, 7526, 7527, 7528, 7529, 7530] as const;
...
492:     for (const port of DEV_PORTS) {
...
499:           console.log('[Electron] Loading from Vite dev server:', url);
500:           await win.loadURL(url);
501:           win.webContents.openDevTools();
502:           return true;
```

显式指址分支（`473: const explicitUrl = process.env.STRATIX_DEV_SERVER_URL;`，473-490）**不开** DevTools；只有扫描分支命中后 `501: win.webContents.openDevTools()`。扫描的命中条件是某端口对 `/<entry>` 的 **HEAD 返回 ok**（`497: const response = await fetch(url, { method: 'HEAD' });` → `498: if (response.ok) {`）。

### C3 口径碰撞：7524 不只是 perf 口径——网关缺省端口就是 7524

- `scripts/perf/perf-baseline.mjs:48`：`const GW_PORT = Number(argValue('--gw-port', '7524'));` —— perf prod 口径把网关架在 **7524**，且 `STRATIX_SERVE_FRONTEND=1` 时网关对 `HEAD /index.html` 回 **200**（`src/stratix-gateway/index.ts:1659-1664`：`expressStatic` 静态面 + `sendFile(index.html)` 兜底；本轮实测 `gateway-head-P.json`：`"status": 200`）。
- **修正（开工时假设被实证推翻）**：生产网关缺省端口**就是 7524**——`src/stratix-gateway/index.ts:384`：`port = parseInt(process.env.PORT || '7524', 10)`；`:381` 注释原话「需要隔离端口的实例仍可用 PORT=7724 WS_PORT=7725 显式覆盖」——7724 只是显式覆盖示例。**缺省 7524 ∈ DEV_PORTS ⇒ 生产 electron 裸跑（无显式指址）即撞口**，不依赖 perf 驱动的口径选择。该扫描分支**无 isPackaged / 打包守卫**（main.ts 全文 grep isPackaged = 0 处）。
- dev 口径显式指址（`scripts/dev.mjs:296`：`STRATIX_DEV_SERVER_URL=http://127.0.0.1:7523/`）⇒ 走 473-490 分支 ⇒ 单 renderer。

### C4 实证 A（P 相位：7524 碰撞口径）→ 双 renderer + DevTools 窗口

electron 启动日志（`evidence/electron-log-key-P.txt`）：

```
electron-P.log:208:[Electron] Entry: index.html (v3 new UI, 单入口)
electron-P.log:213:[Electron] Loading from Vite dev server: http://127.0.0.1:7524/index.html
```

CDP `/json/list`（`evidence/cdp-list-P-t1.json`）——两个 page 靶：

```
page devtools://devtools/bundled/devtools_app.html?...   | DevTools
page http://127.0.0.1:7524/index.html                    | Stratix · 指挥台
```

### C5 实证 B（N 相位：8724 非碰撞口径）→ 单 renderer + loadFile

```
electron-N.log:213:[Electron] Loading from local file: .../tmp/perf-dual-inst/repo/dist/frontend/index.html
```

CDP 靶单仅 1 个 page：`file://.../dist/frontend/index.html`，零 devtools 靶。**同一份 electron 产物、同一套启动参数，唯一自变量 = 网关端口是否 ∈ DEV_PORTS**。

### C6 复现性（P2 相位 = P 相位复跑）→ 同型双 renderer

P2 与 P 日志/靶单/进程数完全同型（digest.json 三相位全量对照）。

## 3. A/B/P2 对照表（正式轮，探针 exit 0）

| 相位 | 网关端口 | 端口 ∈ DEV_PORTS? | 加载方式 | renderer 数 | DevTools 窗口 | 扫描命中日志 | electron 树 RSS |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P | 7524 (WS 7525) | 是 | loadURL `http://127.0.0.1:7524/index.html` | **2** | 1 | 是 | 886044 KB ≈ 865.3 MiB |
| N | 8724 (WS 8725) | 否 | loadFile `dist/frontend/index.html` | **1** | 0 | 否 | 540488 KB ≈ 527.8 MiB |
| P2 | 7524 (WS 7525) | 是（复跑） | loadURL 同 P | **2** | 1 | 是 | 883548 KB ≈ 862.8 MiB |

**Δ（双 vs 单）= 344308 KB ≈ 336 MiB**，即 DevTools renderer + 其 GPU/共享开销——这就是基线报告里「第二个 renderer」的成本来源，且**只存在于碰撞口径**。

## 4. 进程表（/proc 实采，正式轮 t1）

P 相位 electron 树（root pid 111，摘录自 `evidence/proclist-P-electron-tree.txt`；RSS 单位 KB）：

| pid | 角色 | 判据 | RSS | PSS |
| --- | --- | --- | --- | --- |
| 111 | electron:main | 主进程（无 --type） | 149468 | 100198 |
| 303 | renderer（**应用页**） | `--renderer-client-id=4`（低 id = 首个 webContents） | 120364 | 58903 |
| 476 | renderer（**DevTools**） | `--renderer-client-id=7` + CDP 靶 `devtools://devtools/bundled/devtools_app.html` | 332616 | 264370 |
| （其余） | zygote/gpu/utility 等 | cmdline `--type=…` | — | — |

N 相位 electron 树（root pid 934）：

| pid | 角色 | 判据 | RSS | PSS |
| --- | --- | --- | --- | --- |
| 934 | electron:main | 主进程 | 149204 | 99706 |
| 1083 | renderer（应用页，唯一） | `--renderer-client-id=4` | 116148 | 74719 |

P2 相位：1765（cid=4，120024 KB）+ 1939（cid=7，323224 KB）——映射同 P。

renderer RSS 中位数口径（本轮两轮碰撞采样）：应用页 120364/120024 → ~117.5 MiB；DevTools 332616/323224 → ~320 MiB。旧基线 312.5 MiB 与本轮 DevTools renderer 同量级；239.8 MiB 与本轮应用页（~118 MiB）的差异属加载负载/时点差异，不影响计数判定。

## 5. 环境口径备注（复现保真）

- electron 以 `STRATIX_REMOTE=1` 启动（真生产桌面形态：service/gateway 持数据面，壳退化视图；`main.ts:283 BACKEND_PORT = 7524` 硬编码 + `main.ts:388 isRemoteMode = process.env.STRATIX_REMOTE === '1'`）。不带该开关时 electron 主进程崩在 `dataStoreService.initialize`（要求 `@stratix/service` 回退包——仓拆分后共享 node_modules 已无此包，旧基线跑在拆分前），见轮 1 失败日志。
- N 相位应用页因数据面指 7524 而网关在 8724 有一条数据面报错日志（`[Renderer error]: Uncaught ReferenceError: process is not defined`，属产物 bundle 口径，两相位共有）——不影响 renderer 计数与加载路径判定；A/B 的自变量（端口 ∈ DEV_PORTS）与结果（2/1 renderer）边界干净。
- 每条命令独立 PID namespace ⇒ 探针单命令闭环（起→探→采→杀），三轮 teardown 后无业务进程残留（residue 仅本命令 wrapper，见 evidence 各 residue）。

## 6. 命令与退出码台账

| # | 命令（关键形态） | 退出码 | 说明 |
| --- | --- | --- | --- |
| 1 | `bash scripts/perf/build-frontend-prod-copy.sh tmp/perf-dual-inst` | 0（表面）/ 实际断在 ① | 面校验拒了 world 归属陈旧产物 ⇒ fallback 只建 task-engine+contracts，入口缺失被管道 tail 掩码；入口随后由 #2 系列补齐（`node --check` 过） |
| 2 | world 拷贝 + `vite build` + `cp -a` 落 `dist/frontend` + `npm run build:electron` + 副本 package.json `main` 对齐 | 各步 0（wrapper 137 = 旧版探针全局清扫误杀祖先，已修） | 产物三件齐：`dist/stratix-gateway/index.js` / `dist/electron/electron/main.js` / `dist/frontend/index.html` |
| 3 | 探针轮 1（缺 STRATIX_REMOTE=1） | CDP 等待超时 | electron 主进程崩（`Failed to start: ... @stratix/service 不可用`）→ 定位生产形态需 STRATIX_REMOTE=1 |
| 4 | 探针轮 2（out2，全 cmdline 采样） | 137（wrapper 误杀，数据完整） | P/N/P2 首次全绿 |
| 5 | **探针正式轮（out3）** | **0**（`PROBE_EXIT=0`） | 交付证据集 = out3 全量 |
| 6 | `node --check tmp/perf-dual/probe-dual-renderer.mjs` | ok | 探针语法门 |

探针：`tmp/perf-dual/probe-dual-renderer.mjs`（仪器件，gitignored tmp/，不属交付物；证据已拷入本目录 `evidence/`）。

## 7. 判定后的建议（零代码收尾，均不属本任务执行）

1. **测量口径**（perf 驱动，主仓可改）：prod 口径把 `GW_PORT` 缺省挪出 7523-7530（如 8724），或给 electron 显式 `STRATIX_DEV_SERVER_URL`/`STRATIX_NO_DEV_SCAN` 类开关，杜绝扫描分支在 perf 口径下被网关静态面误命中。
2. **误触发面（已升级为实际处置点）**：world 仓 `src/electron/main.ts:501` 对「任何能应答 HEAD `/<entry>` 200 的本地端口」都会误连 + 强开 DevTools。**削减实验已验证**：tmp 副本 bundle 删该行后 3 轮碰撞口径（7524）renderer 2→1、devtools 靶 0、electron 树 RSS 中位 884796→548684 KB（**净省 ~336 MiB**）；官方 dev 链不受影响（走显式分支本就不开 devtools）。bundle hash：pristine `a9473ee0ef08f89e` → 削减后 `e691b42ce90ddc6c`（sha256 前 16 位；削减行 `main.js:23793` 注释标记）。world 仓不可直写 ⇒ 已发 `.stratix-scratch/contract-question.json`（blocking）申请授权，授权后在 world 仓落盘并复验。

## 8. 交付物清单

- 本报告：`reports/perf/dual-renderer/dual-renderer-verdict-20261227.md`
- 证据集：`reports/perf/dual-renderer/evidence/`（summary×3、cdp-list×3、gateway-head×2、electron 日志关键行×3、gateway 日志关键行、electron 进程树×2、digest.json）
- 战报：`reports/weak-model/task_1798333049622_1.md`
- 削减实验证据：`evidence/summary-P-reduced-r{1,2,3}.json`（碰撞口径 + 削减态 3 轮）
- 提问通道：`.stratix-scratch/contract-question.json`（world 仓写授权申请，blocking）
- 代码变更（worktree）：**无**（tmp 副本内的削减实验不入库；worktree 改动仅报告与提问文件）
