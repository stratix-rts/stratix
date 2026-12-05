# task_188 · 常驻内存 / CPU 基线与生产瘦身实证

## 结论

以编译后 service 直接提供静态前端，替代 dev 的 tsx + Vite 常驻链。首轮 service/Vite/esbuild/SQLite 数据原样保留；返修 R1 补测两侧 Electron 各 30 秒窗口及一组真实 Agent CLI 工作负载 15 秒窗口。Electron 与 Agent 加入后，按各分项窗口合成 dev / production 对照：

- 全量分项合成 RSS：1,867.11 → 1,583.41 MiB，减少 283.70 MiB（15.19%）；存活进程数为 13 → 10。
- 全量分项合成 PSS：1,150.18 → 964.09 MiB，减少 186.09 MiB（16.18%）。
- 全量分项合成窗口 CPU：29.508% → 29.505%，减少 0.004 个百分点（相对减少 0.01%）。这里 100% 指一个逻辑 CPU 的满载，不是整机百分比。
- 原 service/Vite/esbuild 小计仍为 RSS 416.81 → 136.07 MiB、PSS 288.72 → 99.61 MiB、CPU 0.700% → 0.267%；production 没有常驻 Vite、tsx、esbuild。
- Electron 本体：RSS 1,054.68 → 1,051.71 MiB（-2.96 MiB，-0.28%）；PSS 508.15 → 511.16 MiB（+3.01 MiB）；CPU 26.011% → 26.440%（+0.429 个百分点）。单次窗口不能把小幅差异归因为稳定优化或回归。
- Agent CLI 是 UI 形态无关的同一份真实 `kimi -p` 模型任务样本，因此两侧均列 395.62 MiB RSS / 353.31 MiB PSS / 2.798% CPU，差值为 0 只是共享口径，不是两次独立测量。
- production 的 service 自身相比 dev 的 tsx 父进程 + 实际 service 子进程合计，RSS 减少 67.09 MiB（33.02%），PSS 减少 21.88 MiB（18.01%）。
- 原 dev / production 及本轮 Electron 两侧的新建空库均为 606,208 bytes；文件体积差为 0。这不是额外产品优化，而是同一初始化数据的实测结果。

“全量分项合成”是把各角色独立采样窗口的末态 RSS/PSS 与窗口 CPU 相加，不是同一时刻的整机快照，也不包含桌面或其它应用。本单证明编译后生产路径消除 dev-only 常驻链，并补齐 Electron / Agent 基线；没有实施或声称额外热点优化。

## 环境、边界与方法

| 项 | 值 |
|---|---|
| 日期 | 2026-12-05（Asia/Shanghai） |
| R1 worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree` |
| R1 基点 | `951b2b46650c1474826fb2e1614fdde85b7f55fc`（含首轮 WIP；其前基点为 `a7cfbec1432316f6514798cdec80ffbc9f1ae6b2`） |
| OS | Linux x86_64，kernel `7.2.15-4-omarchy` |
| Node | v23.11.1 |
| Python | 3.14.8 |
| 采样器 | `scripts/stratix-mem.py`，显式 PID 集合，不扫描或纳入其它 Stratix 实例 |
| 稳定与采样 | 原 service/Vite 样本为入口就绪后空闲 8 秒、30 秒窗口；Electron 为 CDP 确认本轮页面后稳定 12 秒、30 秒窗口；Agent 为真实任务活跃期 15 秒窗口。实际墙钟见各 JSON |
| 构建时序 | `npm run build`、`npm run build:electron` 在采样前完成；采样期间未并行运行 Jest 或 build |
| 数据隔离 | 每侧独立 `mktemp -d`；同时设置 `DATA_DIR` 和优先级更高的 `STRATIX_DATA_DIR`；Electron 另设独立 `STRATIX_LOG_DIR`、XDG 三目录及 `--user-data-dir` |
| 清理 | 启动时记录 PID/PGID；trap 只终止本轮显式记录的进程组。采样后核对所有本轮 PGID 均无残留，不连接或关闭既有窗口 |

RSS 来自 `/proc/<pid>/stat` 驻留页，PSS 来自 `/proc/<pid>/smaps_rollup`。CPU% 严格按两次 stat 的 `utime + stime` tick 差值 ÷ `SC_CLK_TCK` ÷ 实际墙钟窗口 × 100 计算，不是累计 CPU 秒。

正式测量前的预备轮没有进入 A/B。正式样本使用下列动态端口与 PID；其它 owner/dev/自动驾驶进程均未计入。原 dev / production JSON 的 `root` 指向首轮 worktree，这是保留的首轮原始记录；R1 新样本均指向本单 R1 worktree。

### dev 命令摘要

```bash
# DATA_DIR 与 STRATIX_DATA_DIR 均指向 /tmp/stratix-task188-dev-final.Jgc7DL/data
PORT=43929 WS_PORT=36001 BIND_ADDRESS=127.0.0.1 \
  DATA_DIR=/tmp/stratix-task188-dev-final.Jgc7DL/data \
  STRATIX_DATA_DIR=/tmp/stratix-task188-dev-final.Jgc7DL/data \
  setsid node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts

DATA_DIR=/tmp/stratix-task188-dev-final.Jgc7DL/data \
  STRATIX_DATA_DIR=/tmp/stratix-task188-dev-final.Jgc7DL/data \
  setsid node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 34881 --strictPort

python3 scripts/stratix-mem.py --root "$PWD" \
  --sqlite-dir /tmp/stratix-task188-dev-final.Jgc7DL/data --interval 30 \
  --pid 555376 --pid 555377 --pid 555399 --pid 555410 --pid 555628 \
  --json /tmp/stratix-task188-dev-final.Jgc7DL/dev.json
```

`/health` 与 Vite `/` 均返回 200。tsx 启动器派生实际 Node service，Vite 派生一个 esbuild；agent 探测还派生了一个短时 `copilot --version` 进程，它在窗口内退出，指标为 `null`，不计入常驻合计。它不是 agent CLI 工作负载样本。

### production 命令摘要

```bash
npm run build

# DATA_DIR 与 STRATIX_DATA_DIR 均指向 /tmp/stratix-task188-production.a2MTHe/data
PORT=53355 WS_PORT=35495 BIND_ADDRESS=127.0.0.1 \
  DATA_DIR=/tmp/stratix-task188-production.a2MTHe/data \
  STRATIX_DATA_DIR=/tmp/stratix-task188-production.a2MTHe/data \
  STRATIX_SERVE_FRONTEND=1 \
  setsid node dist/stratix-gateway/index.js

python3 scripts/stratix-mem.py --root "$PWD" \
  --sqlite-dir /tmp/stratix-task188-production.a2MTHe/data --interval 30 \
  --pid 555011 --pid 555213 --json /tmp/stratix-task188-production.a2MTHe/production.json
```

`/health` 返回 `status=ok`，`/` 返回含 `<title>` 的静态 HTML。日志确认数据库位于临时目录，且前端来自 `dist/frontend`。采样起点进程树只有编译后 service 与一个短时 agent 探测进程；后者在窗口内退出并被标为 `exited/null`。service 命令行不含 Vite、tsx、esbuild，采样树中也没有这三类常驻进程。

### R1 Electron 命令摘要

```bash
npm run build
npm run build:electron

# dev：另起本轮 tsx service（35357/41263）与 Vite（38861），再启动 Electron。
STRATIX_DEV_SERVER_URL=http://127.0.0.1:38861/ \
  DATA_DIR=/tmp/stratix-task188-electron-dev.WsdtvN/data \
  STRATIX_DATA_DIR=/tmp/stratix-task188-electron-dev.WsdtvN/data \
  STRATIX_LOG_DIR=/tmp/stratix-task188-electron-dev.WsdtvN/logs \
  setsid electron . --config electron.config.json \
  --remote-debugging-port=38569 \
  --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data

PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-mem.py --root "$PWD" \
  --sqlite-dir /tmp/stratix-task188-electron-dev.WsdtvN/data --interval 30 \
  --pid 563062 --pid 563068 --pid 563069 --pid 563073 \
  --pid 563114 --pid 563120 --pid 563189 --pid 563296 \
  --json /tmp/stratix-task188-electron-dev.WsdtvN/electron-dev.json

# production：编译后 service 在 35927 提供 UI，WS=36525，CDP=44767。
STRATIX_DEV_SERVER_URL=http://127.0.0.1:35927/ \
  DATA_DIR=/tmp/stratix-task188-electron-production.HaLNy1/data \
  STRATIX_DATA_DIR=/tmp/stratix-task188-electron-production.HaLNy1/data \
  STRATIX_LOG_DIR=/tmp/stratix-task188-electron-production.HaLNy1/logs \
  setsid electron . --config electron.config.json \
  --remote-debugging-port=44767 \
  --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data

PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-mem.py --root "$PWD" \
  --sqlite-dir /tmp/stratix-task188-electron-production.HaLNy1/data --interval 30 \
  --pid 563919 --pid 563925 --pid 563926 --pid 563928 \
  --pid 563969 --pid 563977 --pid 564097 --pid 564222 \
  --json /tmp/stratix-task188-electron-production.HaLNy1/electron-production.json
```

两侧还分别设置独立 `XDG_DATA_HOME`、`XDG_CACHE_HOME`、`XDG_STATE_HOME`，并移除继承的 Tailscale auth key。CDP `/json/list` 分别确认 page URL 为 `http://127.0.0.1:38861/` 与 `http://127.0.0.1:35927/`；显式 URL 阻止 Electron 扫描并连接既有 7523–7530 实例。PID 集合只从本轮 Electron PGID 中选取 exe 为 `electron` 或 `tailscaled` 的进程；实际样本为 8 个 Electron 进程，无存活 tailscaled，版本探针未混入。

### R1 Agent CLI 工作负载命令摘要

```bash
setsid kimi -p '只读分析 Node CLI transport 的进程生命周期、取消语义和错误传播；不要修改文件、不要调用工具；输出不少于 1200 字审查清单。'
PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-mem.py --root "$PWD" \
  --sqlite-dir /tmp/stratix-task188-agent-final.TlC5FE --interval 15 --pid 562319 \
  --json /tmp/stratix-task188-agent-final.TlC5FE/agent.json
```

这里展示的是实际 prompt 的摘要；操作系统进程标题显示为 `kimi-code`。任务真实调用模型并在采样结束后正常退出 0，stdout 11,991 bytes、stderr 2,818 bytes，内容为进程生命周期审查清单；不是 `--version` 探针。采样器首轮把 `kimi-code` 误归为“其他”，R1 修正分类并加入回归用例后重新跑了上述正式样本，没有事后修改旧 JSON 来伪造分类。

## 分项实测

### 每 PID

| 形态 | role | PID | RSS MiB | PSS MiB | 窗口 CPU% | 状态 |
|---|---|---:|---:|---:|---:|---|
| dev | service（tsx 启动器） | 555376 | 65.05 | 26.51 | 0.000 | alive |
| dev | service（实际 Node） | 555399 | 138.12 | 94.98 | 0.167 | alive |
| dev | Vite | 555377 | 187.19 | 144.03 | 0.500 | alive |
| dev | esbuild | 555410 | 26.45 | 23.20 | 0.033 | alive |
| dev | 其它：agent 探测 | 555628 | 未测得（退出） | 未测得（退出） | 未测得（退出） | exited |
| production | service | 555011 | 136.07 | 99.61 | 0.267 | alive |
| production | 其它：agent 探测 | 555213 | 未测得（退出） | 未测得（退出） | 未测得（退出） | exited |
| dev Electron | main | 563062 | 244.35 | 129.20 | 2.531 | alive |
| dev Electron | zygote | 563068 | 65.82 | 13.17 | 0.000 | alive |
| dev Electron | zygote | 563069 | 67.24 | 11.14 | 0.000 | alive |
| dev Electron | zygote | 563073 | 17.01 | 4.31 | 0.000 | alive |
| dev Electron | GPU | 563114 | 175.98 | 83.88 | 9.592 | alive |
| dev Electron | network utility | 563120 | 103.75 | 31.75 | 0.200 | alive |
| dev Electron | renderer | 563189 | 298.92 | 213.50 | 12.989 | alive |
| dev Electron | audio utility | 563296 | 81.62 | 21.19 | 0.699 | alive |
| production Electron | main | 563919 | 244.54 | 129.08 | 2.364 | alive |
| production Electron | zygote | 563925 | 64.65 | 12.52 | 0.000 | alive |
| production Electron | zygote | 563926 | 65.97 | 11.07 | 0.000 | alive |
| production Electron | zygote | 563928 | 16.71 | 4.33 | 0.000 | alive |
| production Electron | GPU | 563969 | 173.93 | 83.04 | 9.824 | alive |
| production Electron | network utility | 563977 | 98.16 | 28.31 | 0.266 | alive |
| production Electron | renderer | 564097 | 305.47 | 221.27 | 13.253 | alive |
| production Electron | audio utility | 564222 | 82.30 | 21.54 | 0.733 | alive |
| 共享 Agent CLI | 真实 `kimi -p` 工作负载 | 562319 | 395.62 | 353.31 | 2.798 | alive（采样后退出 0） |

Electron 的 main 是无 `--type` 的父进程；renderer、GPU、zygote、network/audio utility 均按本轮 PGID 和命令行 `--type` / `--utility-sub-type` 归组。没有把其它桌面窗口或既有 Electron 算入。

### role 汇总与 dev → production 差值

| role | dev RSS / PSS MiB | dev CPU% | production RSS / PSS MiB | production CPU% | 变化 |
|---|---|---:|---|---:|---|
| service 合计 | 203.17 / 121.50 | 0.167 | 136.07 / 99.61 | 0.267 | RSS -67.09 MiB（-33.02%）；PSS -21.88 MiB（-18.01%）；CPU +0.100 个百分点 |
| Vite | 187.19 / 144.03 | 0.500 | 不常驻 | 不常驻 | 该 dev 常驻项消除 |
| esbuild | 26.45 / 23.20 | 0.033 | 不常驻 | 不常驻 | 该 dev 常驻项消除 |
| Electron 合计（8 进程） | 1,054.68 / 508.15 | 26.011 | 1,051.71 / 511.16 | 26.440 | RSS -2.96 MiB（-0.28%）；PSS +3.01 MiB（+0.59%）；CPU +0.429 个百分点 |
| Agent CLI 工作负载（共享样本） | 395.62 / 353.31 | 2.798 | 395.62 / 353.31 | 2.798 | 同一样本，按口径差值为 0 |
| **全量分项合成总计** | **1,867.11 / 1,150.18** | **29.508** | **1,583.41 / 964.09** | **29.505** | **RSS -283.70 MiB（-15.19%）；PSS -186.09 MiB（-16.18%）；CPU -0.004 个百分点（-0.01%）** |

原始 KiB 合计：dev RSS/PSS = 1,911,920 / 1,177,784，production = 1,621,408 / 987,224；对应差值 290,512 / 190,560 KiB。CPU 使用未四舍五入值求和，dev = 29.5083597921%，production = 29.5046533581%。service 的 CPU 单列略有上升，Electron 的 PSS/CPU 也有小幅反向变化；单次窗口适合作为基线，不足以把这些差归因为稳定回归。

### SQLite 内嵌口径与文件

当前生产适配器实际是 `sql.js` WebAssembly 内存库（`src/stratix-database/sqlite-adapter.ts:1`），提供 better-sqlite3 兼容 API；没有独立 SQLite 进程。其 RSS/PSS/CPU 已归入所属 service（若 Electron 内直接使用，则归入 Electron），不能再虚构一行独立 SQLite 进程指标。

| 形态 | 文件 | 大小 |
|---|---|---:|
| dev | 临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| production | 临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| dev Electron | R1 独立临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| production Electron | R1 独立临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| 差值 | 同一空库初始化口径 | 0 bytes |

## 代码与样本复核

- **重复 esbuild**：dev 进程树只观察到一个 esbuild，PPID 为 Vite；tsx 链没有另一个常驻 esbuild 可执行进程。本轮没有“重复 esbuild”证据，也不能把这个低 CPU 进程称为热点。
- **watch / 轮询**：`scripts/dev.mjs:220` 直接启动 tsx，不是 `tsx watch`；Vite 自带开发期文件监听。`package.json:22` 另有 `dev:backend` 的 nodemon watch 入口，但它不是本次 `npm run dev` 对应链路，也未纳入样本。Vite 整进程窗口 CPU 为 0.500%，未单独插桩 watcher，不能归因成 watch 热点。production 样本没有 Vite、tsx watch、nodemon 或 esbuild 常驻。
- **渲染预算**：本次 build 的 `main` 为 1,065.26 kB（gzip 323.77 kB），`phaser` 为 1,208.13 kB（gzip 332.22 kB），Vite 对二者发出 500 kB chunk 警告。R1 已实测 Electron renderer/GPU 的进程级 RSS/PSS/窗口 CPU，但没有帧率、长任务、堆内存或函数级插桩，不能把进程 CPU 直接归因为某个渲染热点，也未优化它。
- **SQLite 查询**：`src/stratix-gateway/service/storage.ts:399` 复用进程内初始化单例，本轮只见 service / Electron 内嵌库和初始化文件。没有查询次数、慢查询或逐语句 CPU 数据，不能称 SQLite 查询热点，更没有“已优化”的结论。
- **production 静态路径**：`src/stratix-gateway/index.ts:385` 在 `STRATIX_SERVE_FRONTEND=1` 时直接托管 `dist/frontend`；`scripts/smoke-production.mjs` 直接启动编译后 gateway。R1 让 smoke 子进程显式使用内部临时 `DATA_DIR` / `STRATIX_DATA_DIR` / `STRATIX_LOG_DIR`，并以宿主三变量指向空临时目录的真实运行验证：运行期间每 20ms 检查及结束后检查均为空。真实进程树与 smoke 均支持“不常驻 dev-only 进程”的结论。

## 仍存在的边界

- Electron 与 Agent 已完成真实测量，不再是缺失值；但全量总计来自不同时间的角色样本合成，不是同一时刻全进程快照。Agent 由两侧共享一份样本，不能用来比较 UI 形态差异。
- 本轮是窗口打开并稳定后的基线，不覆盖高负载、长时间运行、多 renderer、多个客户端或 Agent 工具调用密集型任务。Agent 样本是模型生成审查文本的真实工作负载，未调用工具。
- 没有帧率、渲染函数、GPU 内部指标或 SQLite 慢查询数据；renderer/GPU 的进程级 CPU 不等于已定位热点，更没有完成对应优化。
- 下列 JSON 是原始留档，路径描述采样当时的临时目录。进程已按本轮 PGID 清理。父会话复核后，`/tmp/stratix-task188-electron-dev.WsdtvN`、`/tmp/stratix-task188-electron-production.HaLNy1`、`/tmp/stratix-task188-agent-final.TlC5FE` 三份样本目录仍保留，未清理；五份嵌入 JSON 均成功解析并完成文档数值/表格核对，其中保留的 Electron dev、Electron production、Agent 三份与对应 `/tmp` 原始文件逐对象相等。最早 dev / production 两份原始 `/tmp` 文件已不存在，本轮未做也不声称五份均完成磁盘重新比对。不删除或回滚首轮误写的外部数据库。

## 原始 JSON

### dev

```json
{
  "timestamp": "2026-12-05T00:20:03.321877+00:00",
  "root": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
  "sampleSeconds": 30.013838237995515,
  "requestedSampleSeconds": 30.0,
  "clockTicksPerSecond": 100,
  "processes": [
    {
      "pid": 555376,
      "role": "服务端 service",
      "exe": "node",
      "args": "node /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree/node_modules/tsx/dist/cli.mjs /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree/src/stratix-gateway/index.ts",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": 66612,
      "pssKb": 27150,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 555377,
      "role": "前端 Vite",
      "exe": "node",
      "args": "node /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree/node_modules/vite/bin/vite.js --host 127.0.0.1 --port 34881 --strictPort",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": 191684,
      "pssKb": 147486,
      "cpuPercent": 0.4997694690381519,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 555399,
      "role": "服务端 service",
      "exe": "node",
      "args": "/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node --require /home/hotjp/Work/stratix/node_modules/tsx/dist/preflight.cjs --import file:///home/hotjp/Work/stratix/node_modules/tsx/dist/loader.mjs /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree/src/stratix-gateway/index.ts",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": 141432,
      "pssKb": 97262,
      "cpuPercent": 0.16658982301271733,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 555410,
      "role": "构建器 esbuild",
      "exe": "esbuild",
      "args": "/home/hotjp/Work/stratix/node_modules/@esbuild/linux-x64/bin/esbuild --service=0.28.2 --ping",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": 27088,
      "pssKb": 23754,
      "cpuPercent": 0.03331796460254346,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 555628,
      "role": "其他（已选进程）",
      "exe": "mise",
      "args": "/home/hotjp/.local/share/mise/shims/copilot --version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": null,
      "pssKb": null,
      "cpuPercent": null,
      "status": "exited",
      "exitPhase": "during-sample"
    }
  ],
  "byRole": {
    "服务端 service": {
      "processCount": 2,
      "rssKb": 208044,
      "pssKb": 124412,
      "cpuPercent": 0.16658982301271733
    },
    "前端 Vite": {
      "processCount": 1,
      "rssKb": 191684,
      "pssKb": 147486,
      "cpuPercent": 0.4997694690381519
    },
    "构建器 esbuild": {
      "processCount": 1,
      "rssKb": 27088,
      "pssKb": 23754,
      "cpuPercent": 0.03331796460254346
    }
  },
  "totals": {
    "processCount": 4,
    "exitedProcessCount": 1,
    "rssKb": 426816,
    "pssKb": 295652,
    "cpuPercent": 0.6996772566534126
  },
  "sqlite": {
    "note": "SQLite is embedded; its RSS/PSS is already included in the owning service/Electron process. File sizes are reported separately.",
    "files": [
      {
        "path": "/tmp/stratix-task188-dev-final.Jgc7DL/data/stratix.db.sqlite",
        "sizeBytes": 606208
      }
    ],
    "totalBytes": 606208
  }
}
```

### production

```json
{
  "timestamp": "2026-12-05T00:18:17.202212+00:00",
  "root": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
  "sampleSeconds": 30.00629309899523,
  "requestedSampleSeconds": 30.0,
  "clockTicksPerSecond": 100,
  "processes": [
    {
      "pid": 555011,
      "role": "服务端 service",
      "exe": "node",
      "args": "node /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree/dist/stratix-gateway/index.js",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": 139340,
      "pssKb": 102005,
      "cpuPercent": 0.2666107397407207,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 555213,
      "role": "其他（已选进程）",
      "exe": "mise",
      "args": "/home/hotjp/.local/share/mise/shims/copilot --version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree",
      "rssKb": null,
      "pssKb": null,
      "cpuPercent": null,
      "status": "exited",
      "exitPhase": "during-sample"
    }
  ],
  "byRole": {
    "服务端 service": {
      "processCount": 1,
      "rssKb": 139340,
      "pssKb": 102005,
      "cpuPercent": 0.2666107397407207
    }
  },
  "totals": {
    "processCount": 1,
    "exitedProcessCount": 1,
    "rssKb": 139340,
    "pssKb": 102005,
    "cpuPercent": 0.2666107397407207
  },
  "sqlite": {
    "note": "SQLite is embedded; its RSS/PSS is already included in the owning service/Electron process. File sizes are reported separately.",
    "files": [
      {
        "path": "/tmp/stratix-task188-production.a2MTHe/data/stratix.db.sqlite",
        "sizeBytes": 606208
      }
    ],
    "totalBytes": 606208
  }
}
```

### Electron dev

```json
{
  "timestamp": "2026-12-05T00:50:00.698229+00:00",
  "root": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
  "sampleSeconds": 30.025759361014934,
  "requestedSampleSeconds": 30.0,
  "clockTicksPerSecond": 100,
  "processes": [
    {
      "pid": 563062,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --config --remote-debugging-port=38569 --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data . electron.config.json",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 250216,
      "pssKb": 132299,
      "cpuPercent": 2.531159964556215,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563068,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote --no-zygote-sandbox",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 67396,
      "pssKb": 13489,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563069,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote",
      "cwd": "/proc/563072/fdinfo",
      "rssKb": 68856,
      "pssKb": 11409,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563073,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote",
      "cwd": "/proc/563072/fdinfo",
      "rssKb": 17416,
      "pssKb": 4412,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563114,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=gpu-process --ozone-platform=wayland --enable-crash-reporter=39a25b08-f4b4-42d0-be2f-d100e0e5b286,no_channel --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data --gpu-preferences=UAAAAAAAAAAgAAAEAAAAAAAAAAAAAAAAAABgAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAIAAAAAAAAAAgAAAAAAAAA --shared-files --field-trial-handle=3,i,4575337560711000626,6769259847696380268,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 180200,
      "pssKb": 85898,
      "cpuPercent": 9.591764076213025,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563120,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=utility --utility-sub-type=network.mojom.NetworkService --lang=zh-CN --service-sandbox-type=none --enable-crash-reporter=39a25b08-f4b4-42d0-be2f-d100e0e5b286,no_channel --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,4575337560711000626,6769259847696380268,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 106236,
      "pssKb": 32517,
      "cpuPercent": 0.199828418254438,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563189,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=renderer --enable-crash-reporter=39a25b08-f4b4-42d0-be2f-d100e0e5b286,no_channel --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data --app-path=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree --enable-sandbox --remote-debugging-port=38569 --ozone-platform=wayland --lang=zh-CN --num-raster-threads=4 --enable-main-frame-before-activation --renderer-client-id=4 --time-ticks-at-unix-epoch=-1796219113605601 --launch-time-ticks=212644849459 --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,4575337560711000626,6769259847696380268,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/proc/563072/fdinfo",
      "rssKb": 306092,
      "pssKb": 218623,
      "cpuPercent": 12.988847186538472,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563296,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=utility --utility-sub-type=audio.mojom.AudioService --lang=zh-CN --service-sandbox-type=none --enable-crash-reporter=39a25b08-f4b4-42d0-be2f-d100e0e5b286,no_channel --user-data-dir=/tmp/stratix-task188-electron-dev.WsdtvN/electron-user-data --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,4575337560711000626,6769259847696380268,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 83580,
      "pssKb": 21695,
      "cpuPercent": 0.6993994638905331,
      "status": "alive",
      "exitPhase": null
    }
  ],
  "byRole": {
    "客户端 Electron": {
      "processCount": 8,
      "rssKb": 1079992,
      "pssKb": 520342,
      "cpuPercent": 26.01099910945268
    }
  },
  "totals": {
    "processCount": 8,
    "exitedProcessCount": 0,
    "rssKb": 1079992,
    "pssKb": 520342,
    "cpuPercent": 26.010999109452683
  },
  "sqlite": {
    "note": "SQLite is embedded; its RSS/PSS is already included in the owning service/Electron process. File sizes are reported separately.",
    "files": [
      {
        "path": "/tmp/stratix-task188-electron-dev.WsdtvN/data/stratix.db.sqlite",
        "sizeBytes": 606208
      }
    ],
    "totalBytes": 606208
  }
}
```

### Electron production

```json
{
  "timestamp": "2026-12-05T00:51:13.386414+00:00",
  "root": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
  "sampleSeconds": 30.02984922498581,
  "requestedSampleSeconds": 30.0,
  "clockTicksPerSecond": 100,
  "processes": [
    {
      "pid": 563919,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --config --remote-debugging-port=44767 --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data . electron.config.json",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 250404,
      "pssKb": 132180,
      "cpuPercent": 2.364314235081996,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563925,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote --no-zygote-sandbox",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 66200,
      "pssKb": 12822,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563926,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote",
      "cwd": "/proc/563927/fdinfo",
      "rssKb": 67552,
      "pssKb": 11336,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563928,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=zygote",
      "cwd": "/proc/563927/fdinfo",
      "rssKb": 17112,
      "pssKb": 4429,
      "cpuPercent": 0.0,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563969,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=gpu-process --ozone-platform=wayland --enable-crash-reporter=fb539139-2749-4e38-a2d3-6d26b1405c93,no_channel --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data --gpu-preferences=UAAAAAAAAAAgAAAEAAAAAAAAAAAAAAAAAABgAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAIAAAAAAAAAAgAAAAAAAAA --shared-files --field-trial-handle=3,i,15645848417701901370,8839961164917510743,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 178100,
      "pssKb": 85037,
      "cpuPercent": 9.823559145763223,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 563977,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=utility --utility-sub-type=network.mojom.NetworkService --lang=zh-CN --service-sandbox-type=none --enable-crash-reporter=fb539139-2749-4e38-a2d3-6d26b1405c93,no_channel --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,15645848417701901370,8839961164917510743,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 100512,
      "pssKb": 28992,
      "cpuPercent": 0.26640160395290097,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 564097,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=renderer --enable-crash-reporter=fb539139-2749-4e38-a2d3-6d26b1405c93,no_channel --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data --app-path=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree --enable-sandbox --remote-debugging-port=44767 --ozone-platform=wayland --lang=zh-CN --num-raster-threads=4 --enable-main-frame-before-activation --renderer-client-id=4 --time-ticks-at-unix-epoch=-1796219113605600 --launch-time-ticks=212717540404 --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,15645848417701901370,8839961164917510743,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/proc/563927/fdinfo",
      "rssKb": 312800,
      "pssKb": 226578,
      "cpuPercent": 13.253479796656823,
      "status": "alive",
      "exitPhase": null
    },
    {
      "pid": 564222,
      "role": "客户端 Electron",
      "exe": "electron",
      "args": "/home/hotjp/Work/stratix/node_modules/electron/dist/electron --type=utility --utility-sub-type=audio.mojom.AudioService --lang=zh-CN --service-sandbox-type=none --enable-crash-reporter=fb539139-2749-4e38-a2d3-6d26b1405c93,no_channel --user-data-dir=/tmp/stratix-task188-electron-production.HaLNy1/electron-user-data --shared-files=v8_context_snapshot_data:100 --field-trial-handle=3,i,15645848417701901370,8839961164917510743,262144 --disable-features=SpareRendererForSitePerProcess --variations-seed-version",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 84276,
      "pssKb": 22055,
      "cpuPercent": 0.7326044108704777,
      "status": "alive",
      "exitPhase": null
    }
  ],
  "byRole": {
    "客户端 Electron": {
      "processCount": 8,
      "rssKb": 1076956,
      "pssKb": 523429,
      "cpuPercent": 26.44035919232542
    }
  },
  "totals": {
    "processCount": 8,
    "exitedProcessCount": 0,
    "rssKb": 1076956,
    "pssKb": 523429,
    "cpuPercent": 26.44035919232542
  },
  "sqlite": {
    "note": "SQLite is embedded; its RSS/PSS is already included in the owning service/Electron process. File sizes are reported separately.",
    "files": [
      {
        "path": "/tmp/stratix-task188-electron-production.HaLNy1/data/stratix.db.sqlite",
        "sizeBytes": 606208
      }
    ],
    "totalBytes": 606208
  }
}
```

### Agent final

```json
{
  "timestamp": "2026-12-05T00:46:31.309908+00:00",
  "root": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
  "sampleSeconds": 15.012420493992977,
  "requestedSampleSeconds": 15.0,
  "clockTicksPerSecond": 100,
  "processes": [
    {
      "pid": 562319,
      "role": "Agent CLI",
      "exe": "node",
      "args": "kimi-code",
      "cwd": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796431036051_7/worktree",
      "rssKb": 405112,
      "pssKb": 361790,
      "cpuPercent": 2.797683425987551,
      "status": "alive",
      "exitPhase": null
    }
  ],
  "byRole": {
    "Agent CLI": {
      "processCount": 1,
      "rssKb": 405112,
      "pssKb": 361790,
      "cpuPercent": 2.797683425987551
    }
  },
  "totals": {
    "processCount": 1,
    "exitedProcessCount": 0,
    "rssKb": 405112,
    "pssKb": 361790,
    "cpuPercent": 2.797683425987551
  },
  "sqlite": {
    "note": "SQLite is embedded; its RSS/PSS is already included in the owning service/Electron process. File sizes are reported separately.",
    "files": [],
    "totalBytes": 0
  }
}
```
