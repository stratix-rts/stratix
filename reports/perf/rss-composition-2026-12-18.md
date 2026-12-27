# gateway 常驻 RSS 构成探针：分解与可瘦点清单（task_188 二步）

> 任务 `task_1797546444474_5` · 角色：试锋（dsh 通道）· 日期：2026-12-18 06:28–06:42 CST
> 性质：**只读探针**。零业务代码改动、零信号、零 kill、零重启、零 inspector、零 systemd 单元改动。
> 上游：`reports/perf/baseline-2026-12-18.md`（M1 基线，筑衡，02:47–03:0x）。本单是它的二步——M1 测了"多少"，本单回答"由什么构成、哪里能瘦"。

## 0. 开工现场（原样贴）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797546444474_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797546444474_5
```

## 1. 环境约束与观测方法

### 1.1 沙箱能力边界（逐条实测，决定本单口径）

worker 命令跑在 bwrap 沙箱（PID namespace 隔离 + 无能力集）里，M1 的逐进程采样口径在本通道**不可复现**。实测证据：

| 探测 | 结果 | 原文证据 |
| --- | --- | --- |
| PID namespace | 隔离 | `NSpid: 9`（无宿主 PID 段）；`/proc` 只有 4 个数字目录（全为本命令树） |
| capabilities | 全零 | `CapEff: 0000000000000000` `CapBnd: 0000000000000000` |
| 宿主 `/proc/<pid>/{smaps,smaps_rollup,fd}` | 不可读 | pidns 翻译后宿主 PID 无映射 → **板斧1/2/3 的逐进程读法不可用** |
| `pstree -p -s <宿主pid>` | 不可用 | 同上 |
| `systemctl --user` / `ss -tlnp` | bus 连接失败 / 无进程归属 | `Failed to connect to user scope bus`；`ss -tlnp` 无 users: 列 |
| `cgroup.procs`（宿主 PID 清单） | 读出全 0 | 内核按读取者的 pidns 翻译，宿主 PID 不可见 |
| DBus user bus（`/run/user/1000/bus`） | **可达** | `busctl --user` 正常调用 systemd（`busctl list` 见 `org.freedesktop.systemd1`） |
| 单元 cgroupfs（`/sys/fs/cgroup/.../stratix-autopilot.service`） | **可读** | 本 worker 的 bwrap 自身就挂在该 cgroup（`/proc/self/cgroup` 实证） |
| journald（`/run/log/journal`） | **可读** | `journalctl --user -u stratix-autopilot.service` 正常出账 |
| 网络 namespace | **与宿主共享** | `net:[4026531833]`（init_net）→ `ss` 系统级 socket 表可用 |
| `/tmp` | 每命令独立 tmpfs | 跨命令不保留 → 原始产物落 `reports/perf/raw/` |

### 1.2 替代观测面（本单实际采用的口径）

1. **单元级 cgroup 账目**（替代逐进程 smaps）：`memory.stat` / `memory.current` / `memory.peak` / `memory.events` / `pids.current`。注意：本单元**没有内部子 cgroup**（`cgroup.stat: nr_descendants 0`，worker 沙箱与 gateway 进程同层），所以 `memory.current` = gateway 进程组 + 当时活跃的 worker 沙箱，**读数时必须先分层**（见 §3 扰动归因）。
2. **DBus 单元属性**：`MainPID` / `MemoryCurrent` / `MemoryPeak` / `TasksCurrent`（`busctl --user get-property`）。
3. **journal verbose 元数据**：带 `_PID` / `_CMDLINE` / `_EXE` / `_COMM`，用它重建进程链与端口归属。
4. **系统级 socket 表**（netns 共享）：`ss -H -tan` 按 7724/7725 端口统计。

### 1.3 观测对象定位（进程链与端口归属）

**DBus MainPID**（`org.freedesktop.systemd1 .../stratix_2dautopilot_2eservice`）：

```
MainPID       u 2492035      ← npm run start:verified（单元 Main PID）
MemoryCurrent t 1802317824   ← 06:33 采样：1.68 GiB（整个 cgroup）
MemoryPeak    t 2260652032   ← 2.11 GiB（当时）
TasksCurrent  t 103
```

**journal verbose 重建的装载链**（`--since "2026-12-18 06:09:50" --until "06:10:25" -o verbose`，同一 `_STREAM_ID` 下的实测 `_PID`/`_CMDLINE`）：

```
systemd --user(1156)
  └─ npm run start:verified            _PID=2492035   ← MainPID
      └─ node scripts/start-gateway-verified.mjs    _PID=2492060
           └─ node scripts/check-python-selftests.mjs  _PID=2492170（启动期自检，退出）
           └─ node --require tsx/dist/preflight.cjs --import tsx/dist/loader.mjs
              src/stratix-gateway/index.ts            _PID=2494325   ← ★ 真正的服务进程
                └─ esbuild --service（tsx 的常驻转译服务，同链）
```

**端口归属**（journal 原文，全部出自 `_PID=2494325` 同一进程）：

```
12月 18 06:09:55 omarchy npm[2494325]: Stratix Gateway running on 127.0.0.1:7724 (standalone mode)
12月 18 06:09:55 omarchy npm[2494325]: WebSocket status sync running on port 7725
```

→ 7724（MCP）与 7725（world-sync ws）同属 PID 2494325，与 M1 结论一致。上一轮实例 `_PID=2494325` 前身（2471853）于 06:09:19 被 systemd 正常停止（journal：`Stopped [systemd-run] ... npm run start:verified`），当前实例 06:09:55 起跑——**M1 采样的是旧实例，本单数据全部来自新实例**。

观测期间 owner dev 实例未触碰：仅以 `ss`（系统级、无进程归属列）旁观端口存在性（7723/53317/7801 全程 LISTEN 未变）。

## 2. 数据节（探针五板斧逐条）

### 2.1 板斧1：smaps 分解 → 单元级 cgroup 分解（逐进程 smaps 不可读，如实标注）

**不可读声明**：worker 沙箱 PID-ns 隔离 + 无 cap（§1.1），`/proc/<宿主pid>/smaps` 与 `smaps_rollup` 均不可达。以单元 cgroup `memory.stat` 替代，它给出的是**本单元全部进程合计**的口径：

**三轮稳定窗原始值**（06:38:37–06:38:57，间隔 10s，脚本 `scripts/perf/unit-memory-probe.sh`，TSV 全文见 `reports/perf/raw/unit-probe-2026-12-18.tsv`）：

| 轮次 | mem_current kB | peak kB | anon kB | file(页缓存) kB | kernel kB | slab kB | pids | /health |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| round1 | 1,953,332 | 2,565,316 | 629,133,312 B | 1,295,327,232 B | 60,289,024 B | 40,412,256 B | 85 | ok |
| round2 | 1,953,944 | 2,565,316 | 629,166,080 B | 1,295,327,232 B | 60,448,768 B | 40,413,456 B | 85 | ok |
| round3 | 1,953,860 | 2,565,316 | 629,170,176 B | 1,295,327,232 B | 60,444,672 B | 40,446,464 B | 85 | ok |

**分解判读**（current 1,953,860 kB ≈ 1.86 GiB，三轮漂移 0.03%）：

| 构成 | 量 | 占比 | 判读 |
| --- | --- | --- | --- |
| anon（私有匿名） | **629 MB ≈ 600 MiB** | ~32% | gateway 进程组的 JS 堆 + 运行时元数据（M1 实测 gateway 单进程 RssAnon 286,924 kB ≈ 280 MiB，含 worker 沙箱后单元 anon 600 MiB 合理） |
| file（文件页缓存入账） | **1,295 MB ≈ 1.24 GiB** | ~66% | 可回收页缓存（见下），**不是硬占用** |
| kernel + slab | ~98 MB | ~5% | 内核侧（pagetables 19.9 MB + slab 40 MB + 其余） |

file 页缓存的来源（`du` 实测，被本单元进程触碰过的热点文件）：

| 路径 | 体积 | 说明 |
| --- | --- | --- |
| `/home/hotjp/Work/stratix-autopilot/node_modules` | 2.7 GB | tsx 直跑 TS 要解析/读入的模块树 |
| `/home/hotjp/Work/stratix-autopilot/dist` | 1.5 GB | 12-15 构建的编译产物（当前服务不加载它，但 vite/测试会触碰） |
| `stratix-autopilot-data/task-workspaces` | **93 GB** | 430 个保留工作区；worker 的 git 操作往页缓存里灌热点 |
| `stratix.db.sqlite` | 14 MB | gateway 数据库（日志实证 Initialized at 该路径） |
| `.stratix/history/` | 1.8 MB | 会话事件归档（容量护栏管理中） |
| `world-snapshot.json` | 204 KB | 世界态快照 |

**单元级账目参照**：`memory.events` 全零（low/high/max/oom/oom_kill = 0，无内存压力事件）；`memory.pressure` total 仅 49,578 µs；限额 `memory.max=max` `memory.high=max` `memory.swap.max=max`（**无上限**，见可瘦点 P0）；`cpu.stat usage_usec 192,055,432`（06:10 起约 30 min ⇒ 平均 ~0.11 核）。

**M1 参照口径**（仅引用不可复测）：M1 逐进程测得 gateway 2053990 RSS 347 MB（RssAnon 287 MB）、五进程链合计 505 MiB。本单新实例上只能给单元合计，gateway 单进程 RSS 无法复测。

### 2.2 板斧2：fd 清单 → socket 计数替代（/proc/<pid>/fd 不可读，如实标注）

**不可读声明**：逐进程 fd 目录不可达（同 §1.1）。以系统级 socket 表替代（netns 共享）：

| 口径 | 实测 |
| --- | --- |
| 7724 端口 socket | LISTEN ×1，ESTAB ×2–4（采样窗内波动），TIME-WAIT ×2 |
| 7725 端口 socket | LISTEN ×1，ESTAB ×0 |
| 全系统 `/proc/net` 计数 | tcp 100 / tcp6 20 / udp 14 / udp6 6 / unix 1433 / raw 1 |

判读：gateway 侧 socket 量级极小（<10 个），**fd 泄漏/异常膨胀不存在 socket 侧证据**。其余 fd 类型（文件/pipe/anon_inode）逐进程计数本通道不可读——如实标注不可读。旁证：单元 `pids.current` 稳定窗 85（含 worker 沙箱），无持续增长迹象（round1-3 恒 85）。

### 2.3 板斧3：进程树与装载链（pstree 不可跑 → journal 重建 + M1 占比引用）

装载链见 §1.3（journal verbose 重建，含每级 `_PID`）。启动时序证据（journal 原文摘录，06:09:55 同秒完成）：

```
Starting Gateway in standalone mode...
[credentials] 已导入凭据「STRATIX_DSH_API_KEY」
[Gateway] task-engine build evidence: status=fresh fresh=true fingerprint=aec64f63...
Initializing SQLite database...  [Database] Initialized at: /home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite
[service] boot ok（characters=0 units=0 records=19 runtime=running）
[StratixDataStore] Initialized with SQLite
Stratix Gateway running on 127.0.0.1:7724 (standalone mode)
WebSocket status sync running on port 7725
```

**esbuild 常驻服务占比**（逐进程 RSS 本通道不可复测，引 M1 实测值计算）：esbuild 16,160 kB / 进程链合计 517,012 kB ≈ **3.1%**；tsx 壳 52,246 kB ≈ 10.1%；npm 包装 53,948 kB ≈ 10.4%；启动校验器 44,072 kB ≈ 8.5%。即：**装载链壳层（npm+verified+tsx+esbuild）合计 ~137 MiB ≈ 链的 27%，而 gateway 本体 ~339 MiB ≈ 73%**。壳层的瘦身边际见 §2.5 P1。

**启动链每次重启都重跑 `build:task-engine`**（`scripts/start-gateway-verified.mjs` 第 37 行 `runStep('① 构建 task-engine', npmBin, ['run', 'build:task-engine'])`）——这是启动期 CPU/IO 尖峰的固定来源，与常驻 RSS 无关但影响重启成本。

### 2.4 板斧4：静态 import 图权重（完整交付，脚本 `scripts/perf/import-graph.mjs`）

从 `src/stratix-gateway/index.ts` 出发的可传递静态 import 图（值导入口径；`import type`/`export type` 单列，tsx/esbuild 转译后剥除；别名 `@/*`→src、`@stratix-core/*`→src/stratix-core、`@stratix-rts/task-engine`→packages/task-engine/src 按源码展开）：

```
entry: src/stratix-gateway/index.ts
reachable_modules: 551
source_bytes: 8092390 (7.72 MiB)
type_only_imports(elided_at_runtime): 506
unresolved_specs: 3
external_deps: 27  builtins: 5
```

**目录分布**（模块数 / 源码字节）：

| bucket | modules | bytes |
| --- | --- | --- |
| src/app/services（其余） | 145 | 2,779,171 |
| src/stratix-gateway | 117 | 2,325,465 |
| src/其他 | 189 | 2,129,964 |
| src/app/services/persistence | 48 | 519,496 |
| packages/task-engine/src | 21 | 228,943 |
| src/stratix-core | 31 | 109,351 |

**子树权重 top10**（可达闭包含自身，SCC 合并计数，脚本内为精确 BFS 闭包）：

| # | subtree_modules | subtree_bytes | fanin | file |
| --- | --- | --- | --- | --- |
| 1 | 551 | 8,092,390 | 0 | src/stratix-gateway/index.ts（入口=全图） |
| 2 | 360 | 6,299,425 | 1 | src/stratix-gateway/service/boot.ts |
| 3 | 249 | 4,672,835 | 2 | src/stratix-gateway/mcp/copilot.ts |
| 4 | 247 | 4,652,633 | 1 | src/stratix-gateway/mcp/transport/http.ts |
| 5 | 246 | 4,638,187 | 2 | src/stratix-gateway/mcp/transport/bearer-auth.ts |
| 6 | 245 | 4,624,611 | 4 | src/stratix-gateway/mcp/server.ts |
| 7 | 218 | 3,667,847 | 2 | src/stratix-gateway/service/stratix-service.ts |
| 8 | 187 | 3,677,874 | 2 | src/stratix-gateway/mcp/tools/task.ts |
| 9 | 146 | 2,722,609 | 2 | src/stratix-gateway/service/task-execution.ts |
| 10 | 138 | 2,575,396 | 1 | src/stratix-gateway/mcp/context.ts |

**扇入 top10**（共享枢纽，动它牵一发动全身）：`src/core/types.ts`（80）、`packages/task-engine/src/index.ts`（42）、`src/stratix-gateway/mcp/envelope.ts`（34）、`src/stratix-agent/types.ts`（28）、`mcp/args.ts`（24）、`core/task/index.ts`（20）、`core/project/entity-scope.ts`（20）、`stratix-core/stratix-protocol.ts`（19）、`cli-transport/transport.ts`（17）、`task-workspace-lifecycle-node.ts`（15）。

**外部依赖** 27 个（去重）：高扇入为 express（26 文件）、fs-extra（10）、ws（5）、axios（4）、mitt（3）、handlebars（2）、cors（1）等；`electron` 仅 2 文件动态探测（`apiKeyStore.ts` / `copilot-credential-store.ts` 都有"plain Node 下返回字符串→放弃"守卫，standalone 模式**不加载** electron 主进程 API，未解析项 `../../electron` 是 tsc-alias 留痕、运行时无碍）。3 条未解析说明符（`../package.json`、`./stratix-nocodb`、`../../electron`）均为包元数据/动态守卫，不构成运行时模块。

**内存含义**：全图 TS 源码仅 **7.72 MiB**、551 个模块——tsx 直跑 TS 的成本不在源码体积，而在：① 转译壳层常驻（npm+verified+tsx+esbuild ≈ 97 MiB，M1 口径）；② V8 逐模块编译产物与元数据（无 inspector 不可细分，如实标注）。`--experimental-strip-types` 可消掉 ①② 的转译器部分，但**属启动链改造，本单不动手**（见 §2.5 P1-B）。

### 2.5 板斧5：可瘦点清单（按性价比排序；不可读项如实标注）

**先声明两个"读不到"**：
- **V8 堆内构成不可读**（无 inspector、不进场——合同红线）：600 MiB 单元 anon 里 JS 堆 / JIT 元数据 / Native 缓存各占多少，本单**没有数据**。M1 的"83% 是匿名内存"到此为止，再往里拆必须开 inspector 或堆快照，两者都需 owner 授权 + 停机窗口。
- **逐进程 smaps/fd/pstree 不可读**（本通道沙箱隔离）：gateway 单进程 RSS 无法在本通道复测；以下引用 M1 逐进程数字处均已标注"M1 口径"。

| 优先级 | 可瘦点 | 证据（数字） | 预估收益 | 成本/风险 | 性价比 |
| --- | --- | --- | --- | --- | --- |
| **P0** | **单元无内存上限**（`memory.max=max`），瞬时 worker 尖峰把 peak 推到 4.35 GiB | 本单实测：06:39:34–06:40:15 单元 current 1.86→4.02→4.12 GiB，`memory.peak` 被推到 4,559,540 kB，pids 85→107；`memory.events` 全 0 说明从未被限 | 防住 4 GiB 级尖峰复发；全机 OOM 域隔离 | 中：需给 worker 沙箱独立子 cgroup 限额（gateway 派单侧支持）或单元级 MemoryHigh 软限；卡限会冻住 worker，要配监护 | **高（防损型）** |
| **P1** | **启动链去壳**：tsx→`node dist`（tsconfig 同构编译已存在） | M1：npm 53,948 + verified 44,072 + tsx 52,246 + esbuild 16,160 kB ≈ **97 MiB RSS 常驻**（PSS 口径 ~40 MiB）；本单：主仓 `dist/` 1.5 GB 已构建（12-15），`dist/stratix-gateway/index.js` 191K 在位，`package.json` `"start": "node dist/stratix-gateway/index.js"` 已定义 | **~97 MiB RSS / ~40 MiB PSS**，且消掉 esbuild 常驻服务与启动期 build:task-engine | 中：`start-gateway-verified.mjs` 的三道门要改成"构建校验 + spawn node dist"模式（指纹门禁逻辑已在脚本内）；属 `scripts/**` + package.json scripts 改动，**本单合同只许写 reports/perf、scripts/perf、reports/weak-model ⇒ 只出清单不动手** | **高（省常驻）** |
| **P2** | **journal 双写与请求级日志降噪** | 本单 journal 计数（今日）：`POST /mcp` 1,025 行、容量护栏 468 行、启动对账缺口 1,609 行；gateway stdout 每请求直写 journald | RSS 收益小（stdout 管道缓冲 <10 MiB），主要收益在 CPU/IO/journald 压力 | 低-中：日志采样/合并属 `src/**` 改动 ⇒ 后续单 | 中 |
| **排除项 A** | **数据面不是 RSS 大头**，勿误方向 | `.stratix/history` 1.8 MB、SQLite 14 MB、world-snapshot 204 KB；容量护栏在正常归档（journal："归档最老事件"） | —（已受控） | — | 已排除 |
| **排除项 B** | **file 页缓存 1.24 GiB 是可回收的**，不是泄漏 | `memory.stat` file 1,295,327 kB vs anon 629 MB；来源是 node_modules 2.7 GB / dist 1.5 GB / task-workspaces 93 GB 的热点页 | 内核自动回收，无需动作；设 memory.high 反而推高回收抖动 | — | 不动 |
| **不可瘦** | **堆内 600 MiB anon 拆解不可读** | 无 inspector；沙箱无权读 gateway 进程 smaps | 拆不动 = 没有靶子；先落 P0/P1，堆内拆解留待授权窗口 | — | 如实标注 |

**一句话结论**：gateway 服务进程链的常驻大头（M1 口径 ~505 MiB RSS）里，**约 97 MiB（19%）是 tsx 直跑 TS 的装载壳层，可经"跑 dist"整体拿掉，这是当下性价比最高的常驻瘦身点**；单元 1.86 GiB 里 ~1.24 GiB 是可回收页缓存、~600 MiB 是 anon（含 worker 沙箱，堆内构成不可读）；真正的风险项是**单元无内存上限 + worker 尖峰**（4.35 GiB peak 实测），建议优先落子 cgroup 限额。

## 3. 防扰动验证（探针前后对照 + 扰动归因）

**探针动作清单**（全部只读）：`GET /health` ×5、cgroupfs 读 ×N、`ss` 系统表、journalctl 读、`busctl get-property`（DBus 只读属性）、du/ls 文件统计、node 静态分析（只读源码文件）。探针自身进程树 RSS 恒定 12.2–12.3 MB（三轮 `sandbox_self_visible_rss_kb` 实测），无信号、无 inspector、无配置写入。

**/health 对照**：

| 时刻 | /health | timestamp |
| --- | --- | --- |
| 06:28:12（探针前） | ok（http/ws/dataStore/sqlite 全 running） | 1797546492836 |
| 06:33:40（探针前） | ok | 1797546820959 |
| 06:38:37（before 正式） | ok | 1797547117591 |
| 06:38:57（after 正式） | ok | 1797547137752 |

**单元级对照与扰动归因**（`reports/perf/raw/unit-probe-2026-12-18.tsv` 全文）：

| 轮次 | 时刻 | current | peak | pids | 判读 |
| --- | --- | --- | --- | --- | --- |
| round1–3（稳定窗） | 06:38:37–06:38:57 | 1,953,332→1,953,944→1,953,860 kB（±0.03%） | 2,565,316 恒定 | 85 恒定 | **探针零扰动**：三轮差值在噪声内（§3 验收口径满足） |
| round4-after | 06:39:34 | 3,768,668 kB（3.59 GiB） | 3,769,496 | 102 | **环境扰动**（见下），非探针所致 |
| round5 | 06:39:45 | 4,217,124 kB（4.02 GiB） | 4,343,500 | 107 | 扰动持续 |
| round6 | 06:40:15 | 2,163,364 kB（2.06 GiB） | 4,559,540 | 65 | 回落；peak 被推高 4.35 GiB |

**扰动归因链**（journal 实证）：06:39:55 `[workspace-reclaim] execute：考察 430 条保留工作区`、06:40:00 `[task-service] 任务工作区 stratix/task_1797546394637_3：commit ef406709...` —— 同秒窗口有兄弟任务 **task_1797546394637_3** 的 worker 沙箱（bwrap + 沙箱内 node 树）在该单元 cgroup 里收尾提交。由于单元内**无子 cgroup**（§1.2），它的内存计入同一 `memory.current`。est7724 从 4 → 2 的波动为 MCP 客户端连接数变化，服务侧无影响。

**结论**：① 探针动作本身零扰动（稳定窗三轮 + /health 前后一致 + 自身足迹恒定）；② 单元级读数必须先摘除 worker 生命周期噪声再解读，round4/5 已归因并标注；③ 顺带实测到一次完整的"worker 尖峰→peak 抬升"事件，成为可瘦点 P0 的直接证据。

## 4. 复跑命令（逐条可跑）

```bash
cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797546444474_5/worktree

# 0) 定位（沙箱内可用口径）
busctl --user get-property org.freedesktop.systemd1 \
  /org/freedesktop/systemd1/unit/stratix_2dautopilot_2eservice \
  org.freedesktop.systemd1.Service MainPID MemoryCurrent MemoryPeak TasksCurrent
journalctl --user -u stratix-autopilot.service --since "<启动时刻-1min>" -o verbose --no-pager | grep -E '_PID|_CMDLINE'

# 1) 单元内存探针（三轮，间隔10s；探针前后各一次 /health）
bash scripts/perf/unit-memory-probe.sh --label round1

# 2) 静态 import 图
node scripts/perf/import-graph.mjs            # 默认入口 src/stratix-gateway/index.ts

# 3) 单元事件与限额
CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
cat $CG/memory.events $CG/memory.pressure; grep -E '^memory|max' <(cat $CG/memory.max $CG/memory.high)

# 4) socket 计数（netns 与宿主共享）
ss -H -tan | awk '$4 ~ /:772[45]$/'
```

## 5. 红线遵守声明

| 红线 | 遵守情况 |
| --- | --- |
| 零业务代码改动 | `git status` 仅新增 `reports/perf/**`、`scripts/perf/**`、`reports/weak-model/**`（见 §6），`src/**` `packages/**` 未触碰 |
| 只写允许目录 | 全部写入限定在 `reports/perf/`、`scripts/perf/`、`reports/weak-model/` |
| 不发信号 / 不 kill / 不重启 | 未调用任何 kill/killall/systemctl restart；systemd 属性只读 |
| 不开 inspector | 未使用 `--inspect`/heap snapshot；堆内构成如实标注不可读 |
| 不改 systemd 单元 | 未写任何 unit 文件/drop-in；仅 DBus 只读属性 |
| owner dev 实例勿扰 | 7723/53317/7801 仅 `ss` 旁观端口存在性，零触碰 |
| 不 push / 不 PR / 不 merge | 未执行；独立 worktree |

## 6. 改动清单

```
scripts/perf/unit-memory-probe.sh      （新，单元级只读内存探针，bash -n 通过）
scripts/perf/import-graph.mjs          （新，静态 import 图权重，node 实跑通过）
reports/perf/raw/unit-probe-2026-12-18.tsv        （新，探针原始 TSV）
reports/perf/raw/import-graph-2026-12-18.txt      （新，import 图原始输出）
reports/perf/rss-composition-2026-12-18.md        （新，本报告）
reports/weak-model/task_1797546444474_5.md        （新，通道交付纪要）
```

## 7. 留给后续单的问题

1. **堆内拆解**（600 MiB anon 的 JS 堆/JIT/缓存构成）：需 owner 授权的 inspector 窗口或启动链内置 `process.memoryUsage()` 周期日志（改 `scripts/start-gateway-verified.mjs`，属启动脚本改动）。
2. **P1 落地**（tsx→dist 去壳，~97 MiB）：改 `start-gateway-verified.mjs` 的 spawn 目标 + 指纹门禁适配，建议独立任务单。
3. **P0 落地**（worker 沙箱子 cgroup 限额）：涉及 gateway 派单执行侧（bwrap 参数/`--cap-add` 或 systemd-run scope），需先在测试通道验证限额行为不卡死 worker。
4. **逐进程口径恢复**：若要复现 M1 的逐进程表，需要在宿主侧跑采样（非沙箱通道），或在 gateway 内置自报接口。
