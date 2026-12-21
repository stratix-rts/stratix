# （P1 取证）macOS Cmd+Q 退出后后台子 agent / CLI 进程不回收 —— 根因取证

- **任务**：task_1797877204711_83
- **取证日期**：2026-12-22
- **取证人**：执矩（发布门禁与治理工程）
- **性质**：**纯取证，零功能改动**（本单未改任何 `src/**`、`scripts/**`、`packages/**`；唯一新增文件是本报告）

---

## 0. 摘要（TL;DR）

**一句话根因**：**「退出应用」在当前架构里不是一个能被系统观测到的事件。**

用户按 Cmd+Q 时，被杀的是**视图壳**（Electron），而**大脑**（gateway service）是一个**独立 daemon**，
两者之间**没有任何父子关系、没有任何退出意���通道**。于是：

- 用户侧的体感 = 「我退出了 app，但后台还挂着十几个 300MB 的 CLI 进程」；
- 系统侧的事实 = 没人告诉 service「用户要走了」，所以 service 继续跑它的轮次；
  而这些 CLI agent 是以 `detached: true` 拉起的（**自成 session / 进程组**），
  **只有活着的父进程显式 killTree 才能收掉它们** —— 父进程一旦非受控退出，子树**永久成孤儿**。

| 假设 | 判定 | 依据摘要 |
|---|---|---|
| **H1** dev 模式 `scripts/dev.mjs` 关停链没覆盖 macOS Cmd+Q | **部分证伪 + 两处真实缺口** | Cmd+Q 走的是「electron 子进程退出 → launcher 的 `exit` 钩子 → shutdown」，这条链**是通的**（`scripts/dev.mjs:138-145`）；真实缺口是 **5s 硬杀预算 < 8s 排空预算 < 10s 关停预算** 的倒挂，以及**登记面不含 CLI agent**（`scripts/dev.mjs:88-95`） |
| **H2** 打包态 `will-quit` 未传播到 service / worker 进程组 | **前提证伪（现象不成立）** | 全仓**没有 `will-quit` 钩子**；Electron **从不 spawn service** ⇒ **根本不存在可传播的父子进程组**。「传播失败」的说法要改写成「**退出意图压根没有通道**」 |
| **H3** 设计语义分歧 —— service 常驻是拆仓铁律，但缺用户退出意图感知面 | **成立，且是主因之一** | 铁律侧证据充分（service 独立 daemon / Electron 退化为可关可换的视图壳）；**退出意图感知面 = 零**，**受控停机入口 = 零** |

**两个独立缺口叠加**：

- **R1（机制层 · 孤儿）**：CLI 以 detached 拉起 ⇒ 只受「活着的父进程显式 killTree」保护；
  macOS 上唯一能兜住这层的**逐个点名收割器退化成「只点名 root」且如实宣称「零残留」**（假绿）；
  SIGKILL 兜底定时器**生在正在退出的宿主进程里** ⇒ 宿主一死，兜底永不到达。
- **R2（语义层 · 缺口）**：退出意图无通道 + 停入口为零（`stratix` CLI 无 `stop`、无 MCP 停机工具、无 REST 停机路由）
  ⇒ 用户无法表达「我要退出了」，也没有一个地方能安全地做「排空 + 回收」。

**本机（Linux）已实证的机制事实**：`detached` 子树在父进程被 `SIGKILL` 后**存活并被 init 收养（ppid=1）** —— 见 §3.2 实测输出。

---

## 1. 取证边界与环境

### 1.1 开工基线

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797877204711_83/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797877204711_83
$ node -v
v23.11.1
$ git log --oneline -1
478546f1 merge(m75): 均衡挪单 pinned-only 闸——候选筛选按 poolUsageClassOf 排除钉死专用池……
```

### 1.2 取证边界（必读）

1. **本机是 Linux ⇒ Cmd+Q 不可复现。** 本单所有关于 macOS 的结论均为**代码级取证 + 进程语义推演**，
   已在每条结论上标注证据等级（`[代码]` / `[实证]` / `[推演]`）。§8 给出 owner 可在 mac 上执行的复现步骤。
2. **`src/electron/**` 已物理出树到 `stratix-world` 仓**（主仓不再跟踪），所以
   「读 `src/electron/main.ts` 生命周期段」必须在对端仓做。**本单已把取证版本钉死**：
   - 主仓 `scripts/repo-split/dev-fallback-manifest.json` 声明 `src/electron/main.ts` 的
     `sourceBlob = 8bb730d80ad7b4ee1e11b4464c24a8c43a340d67`；
   - 本机 `/home/hotjp/Work/stratix-world` @ `master` / `0b6bafa` 的该文件 blob **逐字一致**
     （`git ls-files -s src/electron/main.ts`）；
   - ⇒ 下文 `world src/electron/main.ts:<行号>` 引用的就是**与本仓 master 对齐的那一版**。
3. **未做的事**：未复现（Linux 限制）、未改代码、未装任何东西、未 push / PR / merge、未写主检出、
   未执行 `npm ci` / `npm install`。

### 1.3 术语

按 `docs/UBIQUITOUS-LANGUAGE.md`：**service** = gateway 常驻 daemon；**worker** = 在跑的执行体；
**CLI agent** = 被拉起的外部 CLI 进程（claude / codex / kimi / …）；**进程组 / session** 用 POSIX 口径；
**收割器（reaper）** = `proc-reaper.ts`；**看门狗（watchdog）** = `runtime.ts` 的墙钟 / 空闲看门狗。

---

## 2. 进程拓扑全景（file:line 证据）

### 2.1 CLI agent 是怎么被拉起来的

| 事实 | 证据 |
|---|---|
| CLI 子进程**自成进程组组长**（POSIX `setsid`） | `src/app/services/cli-transport/node-process.ts:173` — `detached: platform !== 'win32'`（在 `spawnBase` 里，`:165-174`） |
| 这个设计**就是为了**让 `killTree` 一发收掉整棵树 | `src/app/services/cli-transport/node-process.ts:13-18` —「POSIX：spawn 时 `detached: true` 让子进程**自成一个进程组组长**，之后 `process.kill(-pid, signal)` 一发就把**组里所有进程**（含孙进程）一起收掉」 |
| 非 Linux（macOS）**无沙箱**，CLI 直跑宿主 | `src/app/services/cli-transport/node-process.ts:115-125`（`sandboxAvailability?.available === false` ⇒ 记降级说明后直接启动原命令）；Electron 侧同样 opt-in（见 §2.4） |

### 2.2 唯一的回收路径

| 事实 | 证据 |
|---|---|
| 杀树 = **进程组信号**，失败才回落杀直接子进程 | `src/app/services/cli-transport/node-process.ts:279-313`（`:305` `process.kill(-pid, signal)`；`:309` 回落 `child.kill`） |
| 收割器（逐个点名 descendant）挂在句柄上 | `src/app/services/cli-transport/node-process.ts:258-266` → `reapProcessTree` |
| 收割器**取证在前**（任何 kill 之前抓齐子孙名单） | `src/app/services/cli-transport/proc-reaper.ts:261-263, 309-325` |
| 收割器**只认 Linux 的 `/proc`** | `src/app/services/cli-transport/proc-fs.ts:120-124` — `readdirSync('/proc')` 抛 ⇒ **返回空表** |
| 组信号在收割器里也要靠 `/proc` 拿 pgrp | `src/app/services/cli-transport/proc-reaper.ts:315-316`（`rootPgrp`）、`:344-352`（`signalGroup`：`pgrp <= 0` 直接 return） |
| cgroup 兜底在非 Linux 直接被否 | `src/app/services/cli-transport/proc-reaper.ts:392` → `cgroupGatePasses` 在 `:248` `if (platform !== 'linux') return false;` |
| **SIGKILL 兜底定时器生在宿主进程里** | `src/app/services/cli-transport/runtime.ts:1757-1764`（`KILL_ESCALATION_DELAY_MS = 2000`，常量在 `:732`），由 `runtime.ts:1743-1768` 的 `killTree(initiator)` 挂上 |
| abort → 终止路径是**同步**接上的 | `src/app/services/cli-transport/runtime.ts:2608-2615`（`effective.signal.addEventListener('abort', onAbort, { once: true })`） |

### 2.3 service 侧（大脑）的生命周期

| 事实 | 证据 |
|---|---|
| standalone 模式才有信号处理器（但它是**缺省**） | `src/stratix-gateway/index.ts:358`（`mode = 'standalone'` 缺省）、`:1784-1787`（入口判定）、`:1742-1748`（`SIGTERM` / `SIGINT` → `gracefulShutdown`） |
| 关停总预算 10s，到界**强退整个进程** | `src/stratix-gateway/index.ts:1622`（`SHUTDOWN_TIMEOUT_MS = 10000`）、`:1717-1720`（`process.exit(1)`） |
| 关停步骤序：**先停大脑**（含执行环） | `src/stratix-gateway/index.ts:1625-1714`，其中 `:1647` `booted.stop()` |
| `booted.stop()` → `service.stop()` | `src/stratix-gateway/service/boot.ts:1651-1668`（`:1667` `service.stop()`） |
| `service.stop()` → 停执行环 | `src/stratix-gateway/service/stratix-service.ts:963-971`（`:969` `stopTaskExecution?.()`） |
| 执行环停 = **受控停止**：abort 在跑轮次 ⇒ 走既有终止路径（killTree 杀整棵树） | `src/app/services/task-service.ts:2839-2849`（缺省 `graceful = true`；`:2842-2845` 自陈「abort ⇒ 杀进程树 ⇒ 远端中止 ⇒ 失败现场保存落库」） |
| 受控停止的排空上界 8s（自陈为了让 gateway 的 10s 预算够用） | `src/app/services/task-service.ts:3029`（`SERVICE_STOP_DRAIN_TIMEOUT_MS = 8000`）、`:3023-3027`（注释自陈 `SHUTDOWN_TIMEOUT_MS = 10000`，留 2s 余量） |

**⇒ 结论**：**service 侧是有受控关停链的，而且它确实会杀 CLI 树。前提是 service 真的收到了 SIGTERM。**

### 2.4 Electron 侧（视图壳）的生命周期

| 事实 | 证据（`world src/electron/main.ts`，blob `8bb730d…`） |
|---|---|
| **没有 `will-quit` 钩子** | 全仓 grep `will-quit` **零命中** |
| `before-quit` 只清 Electron 自己的东西，**不碰 service** | `:1513-1539` — 停 agent 探测（`:1518`）、abort 角色对话（`:1522`）、停 tailscale（`:1525`）、断 OpenClaw（`:1529-1533`）、做备份（`:1536-1538`） |
| macOS 上关窗口**不等于退出** | `:1503-1508` — `window-all-closed` 的 darwin 分支**不** `app.quit()` ⇒ macOS 唯一退出入口是 Cmd+Q |
| 退出标志只用于窗口操作，**不拦新 spawn** | `:125`（`let isQuitting = false`）、读点仅 `:321 :331 :357 :362 :366`；`chat:run`（`:818-930`）**没有** `isQuitting` 检查 |
| Electron 侧拉 CLI 也走同一份 detached 工厂 | `:864` — `createNodeProcessFactory({ pidNamespace: true })`（macOS ⇒ 无 bwrap ⇒ 直跑宿主） |
| **Electron 从不 spawn service** | world `src/electron/main.ts` 全文无 `spawn(` / `fork(` / `execFile(` 的**进程拉起**调用（grep 命中只有注释 `:145 :158 :377` 与 `transport.spawn` `:912`） |

### 2.5 dev 模式（`scripts/dev.mjs`）的关停链

| 事实 | 证据 |
|---|---|
| children 全部 `detached` 拉起（各自成组） | `scripts/dev.mjs:150-155`（`detached: process.platform !== 'win32'`） |
| launcher 自身只挂 SIGINT / SIGTERM | `scripts/dev.mjs:279` |
| **任一 child 退出 ⇒ 触发 shutdown**（Cmd+Q 走的就是这条） | `scripts/dev.mjs:138-145` — `child.on('exit')` → `if (!stopping) { … void shutdown(…) }` |
| shutdown 逆序收：electron **只打 pid**（不打组） | `scripts/dev.mjs:110-116` — `:114` `process.kill(child.pid, 'SIGTERM')`（注释自陈怕把正常退出变成 Chromium 的 "GPU process isn't usable" fatal） |
| 其余 child 走**组信号** | `scripts/dev.mjs:97-104`（`killChildTree` → `:102` `process.kill(-child.pid, signal)`）、`:115`（frontend 用 SIGINT，其余 SIGTERM） |
| **等 5s 后 SIGKILL 硬杀** | `scripts/dev.mjs:117-122` — `:120` `delay(5000)`；`:122` `killChildTree(child, 'SIGKILL')` |
| **pid 登记面只含 launcher 的 children** | `scripts/dev.mjs:88-95` — `processes: children.map(({ name, child }) => …)`；`npm run dev:stop`（`stopRecorded`，`:64-86`）也只杀这三条 |

### 2.6 停机入口（受控关停的入口面）

| 事实 | 证据 |
|---|---|
| `stratix` CLI 命令集 = ready / claim / heartbeat / complete / fail / task / status / merge-train / doctor | `scripts/stratix-cli.mjs:1216-1232`（`case` 枚举） |
| **无 `stop`** | 同上（枚举里没有） |
| **无 MCP 停机工具 / 无 REST 停机路由** | `grep -rln "stratix_service_stop\|service_stop\|stop_service" src/` **零命中** |
| 打包态 service 的真实运行形态 = **独立 systemd user daemon** | 本机 `~/.config/systemd/user/stratix-autopilot.service.d/override.conf` — `ExecStart=/bin/bash -c '… exec …/npm run start:verified'` ⇒ 与 Electron 无父子关系 |

**⇒ 与 owner 22:07 补充事实（「stratix CLI 仅 doctor/start/demo 无 stop」「服务启动后受控关停入口为零」）一致，本单已逐条独立复核。**

---

## 3. R1 机制层：detached 孤儿（核心机制）

### 3.1 机制链（代码级）

```
CLI agent spawn (node-process.ts:173, detached:true ⇒ setsid)
   └─ 自成 session + 进程组组长
      └─ 它拉起的 bash / 工具进程继承这个组（除非自己再 setsid ⇒ 逃逸）
         └─ ★ 唯一的回收路径：活着的父进程显式 killTree
              ├─ 正常收尾：runtime.ts:1743-1768（SIGTERM + 2s 后 SIGKILL 兜底）
              └─ ★ 父进程一旦非受控退出（SIGKILL / 崩溃 / dev.mjs 的 5s 硬杀）
                    ⇒ 没有任何人再对这棵子树发过信号
                    ⇒ 子树存活（PPID 变 1，被 init 收养）
                    ⇒ ★ 且收割器只在「父进程还活着时」才被 arm（runtime.ts:1730-1741 armReap）
```

三个叠加的放大器：

1. **收割器在 macOS 上是假绿**：`reapProcessTree` 靠 `/proc` 枚举 descendant（`proc-reaper.ts:309-316`），
   macOS 无 `/proc` ⇒ `readProcTable` 返回**空表**（`proc-fs.ts:120-124`）⇒
   `descendants = []`、`rootPgrp = 0` ⇒ 组信号也不发（`proc-reaper.ts:345`）⇒ 只 `signalPid(rootPid, SIGTERM)`（`:361`）
   ⇒ 回报里 `survivors` 只统计到 root（`:363-372` + `proc-fs.ts:98-107` 的 `kill(pid,0)` 兜底）
   ⇒ **`zeroResidue: true`（`:417`）被写进日志，含义其实是「root 死了」，不是「树没了」**。
2. **SIGKILL 兜底随宿主一起死**：`runtime.ts:1757-1764` 的 2s 兜底定时器在**宿主进程**里；
   Electron main 正在退出 ⇒ 定时器被拆 ⇒ 扛住 SIGTERM 的 CLI 永远等不到强杀。
3. **宿主退出 ≠ 子树退出**：POSIX `setsid` 之后父子再无生命周期绑定；没有 SIGHUP、没有 PDEATHSIG。

### 3.2 本机（Linux）实证：detached 子树在父进程 SIGKILL 后存活

一次性探针（**不改仓内任何源码**，脚本在 `.stratix-scratch/orphan-probe.mjs`），
与 `node-process.ts:173` 同形态（`detached: true`）：

```
BEFORE (detached child alive):
  child   : 910     899     910     910 Ssl  MainThread
  grandchd: 917     910     910     910 Sl   MainThread
AFTER SIGKILL of detached parent:
  child   : (gone)
  grandchd: 917       1     910     910 Sl   MainThread
RESULT: detached tree SURVIVED parent death => orphan CONFIRMED
```

读法（`ps -o pid,ppid,pgid,sess,stat,comm`）：

- `child` 的 `pgid = sess = 910` = 自己的 pid ⇒ **`setsid` 成功，新 session、无控制终端**；
- 父进程被 `SIGKILL` 后 `child` 消失，但 **`grandchd` 存活且 `ppid` 变成 `1`**（被 init 收养）
  ⇒ **孤儿形态坐实**：这正是 macOS 上「退出后挂十几个 CLI 进程」的形状。

`[实证]` 级别：机制本身与平台无关（`setsid` 语义），macOS 差异只在于**没有 `/proc` 兜底**（§3.1 放大器 1）。

---

## 4. H1 取证：dev 模式 Cmd+Q 是否绕过 shutdown

### 4.1 假设原文

> H1：dev 模式 `scripts/dev.mjs` 关停链没覆盖 macOS Cmd+Q（SIGTERM electron 绕过 shutdown 处理器，service/worker 成孤儿）。

### 4.2 逐条核对

| 断言 | 判定 | 证据 |
|---|---|---|
| 「SIGTERM electron 绕过 shutdown 处理器」 | **不成立** | macOS Cmd+Q 时**用户没有给 Electron 发信号**——是 Electron 自己退出。而 launcher 的 shutdown **不是靠信号触发**的：`scripts/dev.mjs:138-145` 的 `child.on('exit')` 钩子会在 electron 子进程退出时立刻 `void shutdown(0)` ⇒ **这条链是通的** |
| 「launcher 只监听 SIGINT/SIGTERM 所以 macOS 漏了」 | **不是漏点** | `scripts/dev.mjs:279` 监听的是 **launcher 自己**的信号；Cmd+Q 场景下 launcher 自己没收到任何信号，靠的是上面的 `exit` 钩子 —— 已覆盖 |
| 「service/worker 成孤儿」 | **部分成立** | 见 §4.3 |

### 4.3 dev 模式的真实缺口（三处）

**缺口 A —— 预算倒挂（最硬的一条）**

```
dev.mjs 硬杀        5000ms   scripts/dev.mjs:120, :122
task-service 排空   8000ms   src/app/services/task-service.ts:3029
gateway 关停预算   10000ms   src/stratix-gateway/index.ts:1622
```

⇒ dev 模式下 launcher 在 **5s** 就把 backend **组 SIGKILL** 硬杀，而 gateway 的受控关停要 **10s**、
执行环的受控排空要 **8s**。**launcher 提前 3~5s 把「本该温和收尾」的进程砍了。**
被截断的是「杀树之后的收尾」（失败现场保存 / 落库 / 回流），`task-service.ts:2842-2845` 自陈的
「abort ⇒ 杀进程树 ⇒ 远端中止 ⇒ 失败现场保存落库」链条**只跑了一半**。
`[代码]` 推论：`abort → killTree` 在 stop 的**起始**即发（多数情况已落在 5s 内），
所以 dev 模式下 **CLI 树大概率能收掉**；被截断的主要是**账目侧**（落库 / 现场保存），
以及**尚未 spawn 完 / 正在 spawn 的那一轮**。

**缺口 B —— electron 只打 pid 不打组**

`scripts/dev.mjs:111-114`：electron 分支只 `process.kill(child.pid, 'SIGTERM')`，
**不打进程组**（注释自陈怕把正常退出变成 Chromium 的 "GPU process isn't usable" fatal）。
⇒ Electron 的 Chromium 辅助进程（GPU / renderer / zygote）在**非正常路径**上可能残留。
这条在 Cmd+Q 场景下影响小（Electron 自己退得干净），但在 launcher 侧发起 shutdown 的场景下是真缺口。

**缺口 C —— 登记面不含 CLI agent**

`scripts/dev.mjs:88-95` 的 pid 登记只含 launcher 的三个 children（backend / frontend / electron）。
⇒ `npm run dev:stop`（`stopRecorded`，`:64-86`）**收不掉任何 CLI agent**。
⇒ 所有权判据还是「命令行里含 root 路径」（`:53`）—— CLI agent 的命令行不含仓根 ⇒ 即便登记了也判不出「自己人」。

### 4.4 H1 判定

> **H1 部分证伪**：dev 模式的 Cmd+Q **走的是 `child.on('exit') → shutdown` 这条链，不是「信号被绕过」**。
> 真实缺口是 **A（预算倒挂 5s < 8s < 10s）**、**B（electron 不打组）**、**C（登记面不含 CLI，`dev:stop` 够不着）**。
> 其中 **C 才是「用户手动杀进程」这一体感的直接来源之一**：官方给的停机手段压根覆盖不到 CLI。

---

## 5. H2 取证：打包态 `will-quit` 未传播到 service / worker 进程组

### 5.1 假设原文

> H2：打包态 will-quit 未传播到 service/worker 进程组。

### 5.2 逐条核对

| 断言 | 判定 | 证据 |
|---|---|---|
| 「存在 `will-quit` 钩子但没传播」 | **不存在该钩子** | `world src/electron/main.ts` grep `will-quit` **零命中**；`grep -rn "will-quit" world/src/` **零命中**。该文件里的退出相关钩子只有三处：`app.quit()`（`:1490`，启动失败路径）、`app.on('window-all-closed')`（`:1503`）、`app.on('before-quit')`（`:1513`）—— **没有 `will-quit`，也没有 `app.exit`** |
| 「Electron 与 service 是父子，退出时应连带收掉」 | **不是父子** | world `src/electron/main.ts` **从不 spawn service**（§2.4）；`before-quit`（`:1513-1539`）也没有任何 service 相关动作 ⇒ **不存在可传播的「service 进程组」** |
| 「service 应当随 Electron 退出而退出」 | **与架构铁律冲突** | service 是独立 daemon（本机 systemd user 单元 `stratix-autopilot.service` → `npm run start:verified`）；CLAUDE.md 的拆仓铁律「service 常驻持有大脑，Electron 退化为可关可换的视图壳」；`world src/electron/main.ts:162-174` 的迁移说明亦同 |

### 5.3 H2 判定

> **H2 的现象不成立**：不是「传播失败」，而是**「根本没有父子关系，也从来没有过传播链路」**。
> 打包态 Electron 退出 ⇒ service 作为独立 daemon 继续跑 —— 这是**架构内**的，不是 bug。
>
> 但 H2 触到了一个**真实缺口**，需要改写后保留：
> **退出意图没有落到 service 的任何通道**。
> - Electron 侧：`before-quit` 不通知 service（`:1513-1539`）；
> - service 侧：**没有**「用户要退出了」的感知面（WS 断连 ≠ 退出 —— 视图壳本来就该可关可换）；
> - 后果：**service 非受控退出时（kill -9 / 崩溃 / dev.mjs 的 5s 硬杀），在跑的 CLI 树全部变成永久孤儿**
>   （§3 的 R1 机制 + §5.2 的「没有 pid 登记面对账」）。

---

## 6. H3 取证：设计语义分歧

### 6.1 假设原文

> H3：设计语义分歧 —— service 常驻是拆仓铁律（Electron 可重启视图壳），worker 随 service 存活属设计内，
> 但缺用户退出意图感知面。

### 6.2 逐条核对

| 断言 | 判定 | 证据 |
|---|---|---|
| 「service 常驻是铁律」 | **成立** | CLAUDE.md 项目定位；`world src/electron/main.ts:162-174`（「service 进程（gateway 常驻 daemon）**直接** spawn CLI agent … service 关掉 = agent 停机；Electron 关掉 = 只是视图没了」） |
| 「worker 随 service 存活属设计内」 | **成立** | 同上；service 是 daemon，Electron 是可关可换的视图壳 |
| 「缺用户退出意图感知面」 | **成立，且缺口是零** | ① `before-quit` 无 service 通道（`world …:1513-1539`）；② service 侧无「退出意图」入口（无 MCP 工具 / 无 REST 路由 / 无 WS 控制帧）；③ `isQuitting` 只用于窗口（`world …:125, 321, 331, 357, 362, 366`） |
| 「缺受控停机入口」 | **成立** | `scripts/stratix-cli.mjs:1216-1232` 无 `stop`；无 MCP / REST 停机面（§2.6） |
| 「macOS 上 Cmd+Q 是唯一退出入口」 | **成立** | `world …:1503-1508` 的 darwin 分支不 `app.quit()` ⇒ 关窗不退出；Cmd+Q 是唯一触达 `before-quit` 的常规路径 |

### 6.3 H3 判定

> **H3 成立，且是用户体感的**主因**：用户按下 Cmd+Q 的心智模型是「我退出了 ⇒ 都别跑了」，
> 而系统的语义模型是「我关掉了视图 ⇒ 大脑继续持有任务」。
> **两者之间没有任何翻译层**：既没有退出确认（让用户知道后台还在跑），也没有退出意图通道（让 service 收摊），
> 更没有停机入口（让用户能自己收摊）。

---

## 7. 根因判定（综合）

### 7.1 判定

> **根因 = 「退出应用」在当前架构里不是一个能被系统观测到的事件。**
>
> - **视图侧**：Cmd+Q 只让 Electron 退出（`world …:1513-1539`）。Electron 与 service 无父子关系 ⇒ 没有传播链路。
> - **大脑侧**：service 是独立 daemon，收不到任何退出意图 ⇒ 继续跑它的轮次；这在铁律内，但铁律**没配套**退出感知面。
> - **进程层**：CLI agent 以 detached 拉起（`node-process.ts:173`）⇒ 只受「活着的父进程显式 killTree」保护；
>   macOS 上收割器是假绿（`proc-reaper.ts` + `proc-fs.ts:120-124`），SIGKILL 兜底随宿主进程一起死（`runtime.ts:1757`）。
> - **入口层**：受控停机入口为零（`stratix-cli.mjs:1216-1232`；无 MCP / REST 停机面）⇒ 用户只能手动杀。

### 7.2 与用户报告的逐条对账

| 用户/owner 事实 | 本单判定 |
|---|---|
| 「退出应用后后台子 agent 进程不被 kill」 | **成立**（R1 + R2） |
| 「两个问题调用了几个 bot」 | 与本单拓扑一致：remote 模式下（**缺省即开** —— `src/app/main/dev-flags.ts:150-158` 的 `isRemoteModeEnabled()`，末行 `return true; // 缺省即开（task_153 的产品语义反转）`）CLI 由 **service 进程** spawn（`src/stratix-gateway/service/task-execution.ts:230-231` 的 `createNodeProcessFactory({ pidNamespace: true })`） |
| 「后台挂十几个 CLI 进程、每个 300+MB」 | **成立**；每个 CLI 是一个独立 session 的进程组组长（`node-process.ts:173`），300MB 级常驻符合 CLI 进程形态；「十几个」符合「多角色 / 多 bot 并发」 |
| 「用户已手动杀进程 + 退出服务（唯一手段）」 | **成立**：受控停机入口为零（§2.6），`dev:stop` 的登记面不含 CLI（§4.3 缺口 C） |
| 「父会话代码取证：stratix CLI 无 stop / main-entry 无 SIGTERM,SIGINT 处理器 / MCP 无关停工具」 | **部分修正**：`main-entry.ts`（`src/app/main/main-entry.ts`）确实**无** SIGTERM/SIGINT 处理器（grep 零命中）—— 但这是**正确的**：它是**渲染侧组合根**，不是进程宿主；真正装信号处理器的是 gateway（`src/stratix-gateway/index.ts:1742-1748`，缺省 standalone ⇒ 在位）。「无 stop / 无关停工具」两条**成立** |

### 7.3 修复归属（本单只判定，不实施）

| 层 | 缺口 | 归属 |
|---|---|---|
| R2 语义层 | 退出意图感知面 / 受控停机入口 / 退出确认 | **产品层 + service 层**（新增能力，需另立单） |
| R1 机制层 | macOS 收割器假绿 / SIGKILL 兜底随宿主死 / detached 无对账 | **传输层 + service 层**（可独立立单，不依赖产品决策） |

---

## 8. macOS 复现方案

### 8.1 本机限制

本机 Linux ⇒ **无法复现 Cmd+Q**。以下给 owner 可在 mac 上执行的最小步骤。

### 8.2 A. 打包态复现（对应用户报告的主场景）

```bash
# 0) 基线（开应用前）
pgrep -fl 'claude|codex|kimi|gemini|openclaw' | tee /tmp/stratix-cli-baseline.txt

# 1) 起应用（打包态）
npm run electron:build            # 出 dmg/zip；或直接跑已装好的 Stratix.app

# 2) 在应用里问两个问题（触发几个 bot），等它们跑起来
# 3) 看 CLI 进程起来了没（预期若干，各 300MB+）
pgrep -fl 'claude|codex|kimi|gemini|openclaw'

# 4) ⌘Q 退出应用

# 5) 立刻再查一次 —— 复现判据：进程仍在
pgrep -fl 'claude|codex|kimi|gemini|openclaw'

# 6) 坐实孤儿形态：PPID=1 且 PGID=SID=自己
ps -o pid,ppid,pgid,sess,rss,command -p <pid>       # 期望 ppid=1, pgid=sess=<pid>
ps -eo pid,ppid,pgid,sess,command | awk '$4==1'     # 期望扫出一批 SID=1 的会话

# 7) 确认 service 还活着（它没收到任何退出意图）
lsof -nP -iTCP:7724 -sTCP:LISTEN                    # 预期仍在
curl -s http://127.0.0.1:7724/health
```

### 8.3 B. dev 态对照（对应 H1）

```bash
npm run electron:dev
# 重复 A 的 2-5 步，然后：
#   - launcher 是否回收 backend：lsof -nP -iTCP:7524 -sTCP:LISTEN  ⇒ 期望已被收（exit 钩子生效）
#   - CLI 是否被收：pgrep -fl 'claude|...'                          ⇒ 期望大部分被收，个别残留
```

### 8.4 C. 「service 非受控退出 ⇒ CLI 永久孤儿」（**本机 Linux 已可验**）

这条是 R1 的决定性判据，也是 mac 上最省事的复现：

```bash
# 起一轮真任务（或用 demo 造一个长跑 CLI），记下 CLI pid 与 gateway pid
kill -9 <gateway pid>          # 模拟 Electron 退出 / 崩溃 / dev.mjs 的 5s 硬杀
pgrep -fl 'claude|...'         # ⇒ 残留 CLI 仍在，且 ppid=1（孤儿坐实）
```

> 本机已用等价形态实测（§3.2）：`detached` 子树在父进程 `SIGKILL` 后存活、`ppid` 变 `1`。

### 8.5 D. 建议在 mac 上同步采集的证据（便于定案）

1. `ps -eo pid,ppid,pgid,sess,rss,etime,command | grep -i claude`（退出前 / 退出后各一份）；
2. 应用退出瞬间的 service 侧日志（`~/.local/share/stratix` 日志目录）—— 看有没有任何「退出」字样
   （预期**没有**，这本身就是 R2 的证据）；
3. 是否 systemd 在跑 service（`launchctl list | grep -i stratix` / `lsof -iTCP:7724`）。

---

## 9. 修法建议（四层优雅关停设计）

> 本单**不改代码**（纯取证）。以下为建议，按派单给定的四层参考展开，每层给出**落点**与**判据**。

### L1 退出语义分层 + 退出确认对话框（产品层）

先把「退出」拆成三档，**语义先立住**，再谈实现：

| 档 | 触发 | 语义 | 结果 |
|---|---|---|---|
| **视图退出**（View Exit） | 关窗口（macOS 惯例，`world …:1503-1508` 现有行为） | 只关视图 | 大脑继续；service 不动 |
| **大脑暂停**（Brain Suspend） | 用户显式选择 / 退出确认里选「先放着」 | 停止派新单 + 把在跑轮次**挂起**（checkpoint 落库） | CLI 进程与内存释放；任务可恢复 |
| **大脑停机**（Brain Stop） | 用户显式选择 / `stratix stop` | service 受控退出 + 收割全部 CLI 树 | 干净停机 |

**退出确认对话框（派单点名要的产品层建议）**：
macOS Cmd+Q 时，若当前有 N 个 agent 在跑（service 侧可读的在跑轮次数），
弹一次确认：「**有 N 个 agent 在跑。退出后它们会继续在后台跑（大脑常驻）；是否连同停掉？**」
—— 文案要点是把「大脑常驻」这条铁律**翻译给用户**，而不是让用户撞上惊喜。
落点：`world src/electron/main.ts` 的 `before-quit` 加 `event.preventDefault()` + 确认面；
**需要一条 service 读口**（在跑轮次数）+ **一条退出意图片段**（WS 控制帧或 `POST /api/lifecycle/exit-intent`）。

### L2 checkpoint 复用挂起语义（把「杀掉」改成「挂起」）

「大脑暂停」不必杀任务：复用工作区已有的交付血统（HEAD / commit）做 checkpoint，
把轮次标成**挂起**而不是 failed，再释放 CLI 进程与内存（300MB × N 的直接收益）。

- 落点：任务状态机（`packages/task-engine/src/task-machine.ts`）加 `suspended` 档；
  `src/app/services/task-service.ts` 的 stop 链复用**既有**的 abort ⇒ killTree ⇒ 失败现场保存链
  （`:2842-2845`），把终局分类从 `aborted` 改判成「挂起」而非 failed。
- 判据：暂停后 **CLI 进程数归零**、任务状态为 suspended、恢复后能从 checkpoint 续跑。

### L3 启动按需恢复 + 限速

service 启动时**不全量**拉起挂起的轮次：按需恢复（用户回到那个角色 / 那个 mission 再恢复），
并带**并发上限 + 退避**，避免「一起醒」把内存打爆（这正是用户看到的 300MB×N 的同款形态）。

- 落点：`src/stratix-gateway/service/boot.ts` 的 restore 段（`:1671` 返回面里的 `restore`）
  + `src/app/services/task-service.ts` 的出队限速。
- 判据：service 重启后 5 分钟内 CLI 进程数 ≤ 限速上限；恢复动作不与其它恢复并发叠加。

### L4 空闲 worker 自动收割（补 macOS 假绿）

现状：传输层有**轮次级**空闲看门狗（`runtime.ts` 的 `idle_timeout` —— 一轮没输出就判死），
**没有**「进程还活着但没人要」的**全局空闲收割器**。

- 落点 1（**必修**）：`src/app/services/cli-transport/proc-reaper.ts` 补 **darwin 分支** ——
  macOS 没有 `/proc`，必须换成 `ps -o pid,ppid` / `pgrep -P` 递归点名，
  否则 `zeroResidue` 在 macOS 上**永远是假绿**（§3.1 放大器 1），收割器等于没装。
- 落点 2：service 侧新增**空闲收割器**：按 pid 登记表（谁拉起的 / 最后活动时间）把 N 分钟内
  没有轮次占用的 CLI 树收掉；收之前走 reap（逐个点名），收完写审计。
- 落点 3：**SIGKILL 兜底不能只活在宿主里** —— 宿主要退出时，要么在退出前**同步等**兜底窗口，
  要么把「待强杀的 pid 集合」落盘、由下一次启动对账收尸（见下）。

### 附：两条「最小止血」建议（成本最低、收益最大，建议**优先**于上面四层）

- **S1 —— 加一条 `stratix stop`（或 `stratix service stop`）**：
  受控关停入口 = 给 service 发 SIGTERM → service 走**既有**的 graceful 链
  （`index.ts:1743` → `boot.ts:1667` → `stratix-service.ts:969` → `task-service.ts:2842-2845` 的 killTree）
  → 收割 CLI 树。
  **一行入口就消掉「用户唯一手段是手动杀」这条体感**；实现面几乎全复用。
- **S2 —— CLI 进程组「持久登记 + 启动对账」**：
  CLI spawn 后立刻把 `(pid, pgid, 启动时间, 拉起者)` 写进 service 侧的 pid 登记表；
  service 启动时对账，把**上次没登记在案**（= 上次非受控退出留下的）的组收掉。
  这条直接堵住 R1 的「父进程一死就成孤儿」，且**不依赖任何产品决策**，可独立立单。
  （配套：`dev.mjs` 的 pid 登记面 `scripts/dev.mjs:88-95` 也应把 CLI 纳进去。）

---

## 10. 零功能改动声明 + 验证记录

### 10.1 改动清单

| 文件 | 性质 |
|---|---|
| `reports/design/quit-orphan-cli-forensics-20261222.md` | **本报告（唯一新增）** |

- `src/**`、`scripts/**`、`packages/**`、`package.json`：**零改动**；
- 未 push / PR / merge；未写主检出；未 `npm ci` / `npm install`；未装任何东西；
- 探针脚本 `.stratix-scratch/orphan-probe.mjs` 落在**合同豁免目录**（`.stratix-scratch/` 不在写范围审计里，
  且按合同收尾自动清理）。

### 10.2 合同验证命令实跑

```
$ echo "step0: $(node -v)"
step0: v23.11.1

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck
[sync-dev-fallback] world 仓 = /home/hotjp/Work/stratix-world @ 0b6bafae
[sync-dev-fallback] 已物化 286 份 World 面副本（不进 git）
typecheck exit=0                      ← ✅ 通过

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck:tests
typecheck:tests exit=0                ← ✅ 通过
```

**两处必要说明（如实记录，不隐瞒）**：

1. **`STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world` 是必需的环境变量**，不是可选项：
   本 worktree 下的 `stratix-world/` 是**空目录**（不是检出），
   `scripts/sync-dev-fallback.mjs` 的 `resolveWorldRoot` 三个候选
   （`--world` → env → `<repo>/stratix-world` → `<repo>/../stratix-world`）**全部解析不到**，
   ⇒ `pretypecheck` 的物化会失败 ⇒ typecheck 直接红。
   这与本机 systemd 单元的 `world.conf` drop-in 里记的**同一类**问题
   （`~/.config/systemd/user/stratix-autopilot.service.d/world.conf` 的注释明写
   「worktree 在 /tmp 深处时 resolveWorldRoot 候选全部解析不到 ⇒ 预检失败」）是**存量**问题，非本单引入。
   本单只**加环境变量**绕过，**未改任何脚本**。
2. **物化副作用**：`pretypecheck` 把 `stratix-world` 仓的 286 份 World 面副本物化进本 worktree
   （`src/electron/**`、`src/hud/**`、`src/world/**`）。
   这些路径**本来就被仓内忽略规则覆盖**（`git check-ignore -v` 实跑：`.gitignore:149` 的 `/src/electron/`、
   `.gitignore:150` 的 `/src/hud/`）⇒ 对 git 完全不可见；
   `git status --porcelain --untracked-files=all` 实跑**只有本报告一个条目**，物化清单自身已被置 `skip-worktree`。
   ⇒ **不构成合同写范围越界**，但如实记录在此。

### 10.3 未跑的验证（如实说明）

- **未跑全量 jest**：本单是纯取证（零功能改动），改动面只有一份 md 报告；
  且按 CLAUDE.md《硬件保护》与《Subagent 资源纪律》，CPU 密集型任务不与其它并行。
  合同给定的验证块**只含两条 typecheck**，均已实跑通过。
- **未在 macOS 上实跑**：本机 Linux，Cmd+Q 不可复现（§8 已给 owner 最小步骤）。
- **未跑 eslint**：本单未改任何 `.ts` / `.mjs` 源文件（eslint 的验收命令按仓内记忆也不列 `tests/`、`scripts/` 全目录）。

---

## 11. 附：本次取证引用的文件清单（便于复核）

| 文件 | 用途 |
|---|---|
| `scripts/dev.mjs` | H1 全部证据（信号面 / spawn 形态 / shutdown / pid 登记） |
| `scripts/stratix-cli.mjs` | 停入口为零（命令集枚举） |
| `scripts/sync-dev-fallback.mjs` + `scripts/repo-split/dev-fallback-manifest.json` | `src/electron/**` 出树事实 + 取证版本钉死（blob `8bb730d…`） |
| `world src/electron/main.ts`（`/home/hotjp/Work/stratix-world` @ `0b6bafa`） | H2 / H3 全部证据（无 `will-quit` / `before-quit` 内容 / 不 spawn service / `isQuitting` 覆盖面） |
| `src/app/services/cli-transport/node-process.ts` | R1 核心（`detached` 拉起 / killTree / reapTree 挂点 / 非 Linux 降级） |
| `src/app/services/cli-transport/proc-reaper.ts` + `proc-fs.ts` | macOS 收割器假绿的完整链路 |
| `src/app/services/cli-transport/runtime.ts` | SIGKILL 兜底定时器 / abort 接线 |
| `src/stratix-gateway/index.ts` | service 侧信号处理器 + 关停预算与步骤序 |
| `src/stratix-gateway/service/boot.ts` / `stratix-service.ts` | service → 执行环的停机链 |
| `src/app/services/task-service.ts` | 受控停止语义（graceful 默认开）+ 8s 排空预算 |
| `~/.config/systemd/user/stratix-autopilot.service.d/*` | 打包态 service 的真实运行形态（独立 daemon） |
