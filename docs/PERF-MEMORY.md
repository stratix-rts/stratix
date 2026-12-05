# task_188 · 常驻内存 / CPU 基线与生产瘦身实证

## 结论

同一 worktree、同一基点上，以编译后 service 直接提供静态前端，替代 dev 的 tsx + Vite 常驻链，在本轮 30 秒空闲窗口中实测：

- 总 RSS：416.81 → 136.07 MiB，减少 280.74 MiB（67.35%）。
- 总 PSS：288.72 → 99.61 MiB，减少 189.11 MiB（65.50%）。
- 窗口 CPU：0.700% → 0.267%，减少 0.433 个百分点（相对减少 61.90%）。这里 100% 指一个逻辑 CPU 的满载，不是整机百分比。
- production 的 service 自身相比 dev 的 tsx 父进程 + 实际 service 子进程合计，RSS 减少 67.09 MiB（33.02%），PSS 减少 21.88 MiB（18.01%）。
- 两侧新建空库均为 606,208 bytes；文件体积差为 0。这不是额外产品优化，而是同一初始化数据的实测结果。
- production 样本没有常驻 Vite、tsx、esbuild；现有 production 路径已经满足本单要求，因此没有为制造差异而修改业务代码或 JS 启动脚本。

本单只证明“编译后生产路径替代 dev 常驻链”的瘦身效果。没有实施或声称额外热点优化。

## 环境、边界与方法

| 项 | 值 |
|---|---|
| 日期 | 2026-12-05（Asia/Shanghai） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796429362848_4/worktree` |
| 基点 | `a7cfbec1432316f6514798cdec80ffbc9f1ae6b2` |
| OS | Linux x86_64，kernel `7.2.15-4-omarchy` |
| Node | v23.11.1 |
| Python | 3.14.8 |
| 采样器 | `scripts/stratix-mem.py`，显式 PID 集合，不扫描或纳入其它 Stratix 实例 |
| 稳定与采样 | 两个 HTTP 入口就绪后空闲 8 秒；两侧均请求 30 秒窗口，实际墙钟窗口见原始 JSON |
| 构建时序 | `npm run build` 在采样前完成；采样期间未并行运行 Jest 或 build |
| 数据隔离 | 每侧独立 `mktemp -d`；同时设置 `DATA_DIR` 和优先级更高的 `STRATIX_DATA_DIR` |
| 清理 | 启动时记录 PID/PGID；trap 只终止命令行属于本 worktree 的本次进程组，并删除各自临时目录 |

RSS 来自 `/proc/<pid>/stat` 驻留页，PSS 来自 `/proc/<pid>/smaps_rollup`。CPU% 严格按两次 stat 的 `utime + stime` tick 差值 ÷ `SC_CLK_TCK` ÷ 实际墙钟窗口 × 100 计算，不是累计 CPU 秒。

正式测量前的预备轮没有进入 A/B。正式样本使用下列动态端口与 PID；其它 owner/dev/自动驾驶进程均未计入。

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

## 分项实测

### 每 PID

| 形态 | role | PID | RSS MiB | PSS MiB | 窗口 CPU% | 状态 |
|---|---|---:|---:|---:|---:|---|
| dev | service（tsx 启动器） | 555376 | 65.05 | 26.51 | 0.000 | alive |
| dev | service（实际 Node） | 555399 | 138.12 | 95.00 | 0.167 | alive |
| dev | Vite | 555377 | 187.19 | 144.03 | 0.500 | alive |
| dev | esbuild | 555410 | 26.45 | 23.20 | 0.033 | alive |
| dev | 其它：agent 探测 | 555628 | 未测得（退出） | 未测得（退出） | 未测得（退出） | exited |
| production | service | 555011 | 136.07 | 99.61 | 0.267 | alive |
| production | 其它：agent 探测 | 555213 | 未测得（退出） | 未测得（退出） | 未测得（退出） | exited |

### role 汇总与 dev → production 差值

| role | dev RSS / PSS MiB | dev CPU% | production RSS / PSS MiB | production CPU% | 变化 |
|---|---|---:|---|---:|---|
| service 合计 | 203.17 / 121.50 | 0.167 | 136.07 / 99.61 | 0.267 | RSS -67.09 MiB（-33.02%）；PSS -21.88 MiB（-18.01%）；CPU +0.100 个百分点 |
| Vite | 187.19 / 144.03 | 0.500 | 不常驻 | 不常驻 | 该 dev 常驻项消除 |
| esbuild | 26.45 / 23.20 | 0.033 | 不常驻 | 不常驻 | 该 dev 常驻项消除 |
| Electron | 未测 | 未测 | 未测 | 未测 | 见“缺口” |
| Agent CLI 工作负载 | 未测 | 未测 | 未测 | 未测 | 见“缺口” |
| **常驻总计** | **416.81 / 288.72** | **0.700** | **136.07 / 99.61** | **0.267** | **RSS -280.74 MiB（-67.35%）；PSS -189.11 MiB（-65.50%）；CPU -0.433 个百分点（-61.90%）** |

service 的 CPU 单列略有上升，而总 CPU 下降；单次空闲窗口适合作为本轮基线，不足以把 0.1 个百分点的差归因为稳定回归。

### SQLite 内嵌口径与文件

当前生产适配器实际是 `sql.js` WebAssembly 内存库（`src/stratix-database/sqlite-adapter.ts:1`），提供 better-sqlite3 兼容 API；没有独立 SQLite 进程。其 RSS/PSS/CPU 已归入所属 service（若 Electron 内直接使用，则归入 Electron），不能再虚构一行独立 SQLite 进程指标。

| 形态 | 文件 | 大小 |
|---|---|---:|
| dev | 临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| production | 临时 DATA_DIR 下 `stratix.db.sqlite` | 606,208 bytes（0.578 MiB） |
| 差值 | 同一空库初始化口径 | 0 bytes |

## 代码与样本复核

- **重复 esbuild**：dev 进程树只观察到一个 esbuild，PPID 为 Vite；tsx 链没有另一个常驻 esbuild 可执行进程。本轮没有“重复 esbuild”证据，也不能把这个低 CPU 进程称为热点。
- **watch / 轮询**：`scripts/dev.mjs:220` 直接启动 tsx，不是 `tsx watch`；Vite 自带开发期文件监听。`package.json:22` 另有 `dev:backend` 的 nodemon watch 入口，但它不是本次 `npm run dev` 对应链路，也未纳入样本。Vite 整进程窗口 CPU 为 0.500%，未单独插桩 watcher，不能归因成 watch 热点。production 样本没有 Vite、tsx watch、nodemon 或 esbuild 常驻。
- **渲染预算**：本次 build 的 `main` 为 1,065.26 kB（gzip 323.77 kB），`phaser` 为 1,208.13 kB（gzip 332.22 kB），Vite 对二者发出 500 kB chunk 警告。这是构建体积证据；本轮未启动浏览器/Electron 做渲染 CPU、帧率或堆内存测量，因此不声称渲染运行时热点，也未优化它。
- **SQLite 查询**：`src/stratix-gateway/service/storage.ts:399` 复用进程内初始化单例，本轮只见 service 内嵌库和一个初始化文件。没有查询次数、慢查询或逐语句 CPU 数据，不能称 SQLite 查询热点，更没有“已优化”的结论。
- **production 静态路径**：`src/stratix-gateway/index.ts:385` 在 `STRATIX_SERVE_FRONTEND=1` 时直接托管 `dist/frontend`；`scripts/smoke-production.mjs:12` 直接启动编译后 gateway。本轮真实进程树与 smoke 均支持“不常驻 dev-only 进程”的结论。

## 缺口

- **Electron 未测**：现有 Electron 启动还涉及构建主进程、窗口/CDP 和用户桌面会话；本轮没有安全隔离窗口样本，未把缺失值写成 0。
- **Agent CLI 工作负载未测**：没有派发真实模型任务，也没有启动常驻 CLI；短暂的 `copilot --version` 探测不是工作负载，且已退出。Agent CLI 的 RSS/PSS/CPU 仍是缺口。
- 本轮是启动后空闲基线，不覆盖高负载、长时间运行、浏览器渲染或多个客户端。
- 临时 DATA_DIR 已按安全纪律删除；下列 JSON 是本轮原始留档，路径描述的是采样当时的临时目录。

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
