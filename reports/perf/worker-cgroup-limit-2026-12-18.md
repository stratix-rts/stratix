# worker 沙箱 cgroup 内存限额（task_188 P0 防损）

> 任务 `task_1797552253533_23` · 角色：筑衡（openclaw 通道）· 日期：2026-12-18
> 依据：`reports/perf/rss-composition-2026-12-18.md` §2.5 P0（单元无内存上限，worker 尖峰把 peak 推到 4.35 GiB）
> 交付形态：工作树留痕（**未 commit / 未 push / 未开 PR / 未合并**）

## 0. 开工输出（实际工作目录与分支）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797552253533_23/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797552253533_23
```

## 1. 本单要解决什么（依据原文）

`reports/perf/rss-composition-2026-12-18.md` §2.5 的 P0 行原文：

> **单元无内存上限**（`memory.max=max`），瞬时 worker 尖峰把 peak 推到 4.35 GiB
> —— 本单实测：06:39:34–06:40:15 单元 current 1.86→4.02→4.12 GiB，`memory.peak` 被推到 4,559,540 kB，
> pids 85→107；`memory.events` 全 0 说明从未被限
> —— 防住 4 GiB 级尖峰复发；全机 OOM 域隔离
> —— 中：需给 worker 沙箱独立子 cgroup 限额（gateway 派单侧支持）或单元级 MemoryHigh 软限；
> 卡限会冻住 worker，要配监护

同报告 §1.2 记的机制事实：**单元内没有内部子 cgroup**（`cgroup.stat: nr_descendants 0`），
gateway 进程与 worker 沙箱同层 ⇒ worker 的内存尖峰与 gateway 本体**共用同一个 memory.max**。
本单就是补上这个「独立子 cgroup」。

本单**不做**的事（依据同表 P1/P2，属别的单）：启动链去壳（tsx → node dist）、journal 降噪、堆内构成拆解。

## 2. 方案与关键取舍（每条都有实测依据）

### 2.1 为什么是「子 cgroup」而不是给单元设 MemoryHigh

单元级软限会把 gateway 本体一起限住：gateway 常驻 ~1.9 GiB（§1.2 的 `memory.current` 1.95 GiB，
其中约 1.24 GiB 是可回收页缓存），worker 尖峰再叠上去 ⇒ 阈值要么形同虚设，要么 gateway 自己先被打死。
**只限 worker** 才是 P0 的本意（隔离 OOM 域，不是限速）。

### 2.2 为什么不用 systemd-run（尽管本机可用）

本机 `systemd-run --user --scope` **可用**（实测）：

```
$ systemd-run --user --scope --unit=stratix-cgroup-probe --property=MemoryMax=64M \
    /bin/sh -c 'cat /proc/self/cgroup'
Running as unit: stratix-cgroup-probe.scope; invocation ID: 2c957e4ce01148d2bdf1083fd5bc34c4
0::/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-cgroup-probe.scope
```

但**不采用**，理由是结算与回收语义会破：

| systemd-run 形态 | 后果 |
| --- | --- |
| `systemd-run --user --unit=…`（服务形态） | worker 变成 systemd 管的独立服务 ⇒ **不再是 gateway 的子进程** ⇒ ① stdout/stderr 要靠 `--pipe` 转发（多一层协议）；② **killTree 打不到它** ⇒ 超时/取消时收不干净，留下「客户端被杀、服务还在跑」的孤儿 |
| `systemd-run --user --scope` | scope 形态下 systemd-run 自己进 scope 再 exec ⇒ 进程关系保住了，但 worker 的 cgroup 由 systemd 托管 ⇒ 组名/限额/清理都得走 systemd 口径，且本机 `systemctl --user` 在该通道曾出现 bus 连接失败（perf 报告 §1.1），把防损开关挂在它上面不稳 |

**孤儿服务 = 任务合同明令禁止的「无声挂死」**。cgroup fs 组装是唯一既保住「worker 仍是 gateway 的子进程」
（killTree / 收割器 / 四条终态路径全部照旧）又给得出 memory.max 的路子。

### 2.3 父组怎么选（读宿主事实，不猜）

cgroup v2 的硬约束：**一个组不能既有直属进程、又有启用了域控制器的子组**（no-internal-process）。
实测 gateway 所在单元组：

```
$ CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
$ cat $CG/cgroup.subtree_control        # 空 ⇒ 不能在这里给子组加 memory 控制器
$ wc -l < $CG/cgroup.procs               # 15 ⇒ 单元组有直属进程（再加控制器会被内核拒）
$ cat $CG/memory.max                     # max ⇒ 这就是 P0 的「无上限」现场
$ cat $(dirname $CG)/cgroup.subtree_control   # memory pids
$ wc -l < $(dirname $CG)/cgroup.procs         # 0 ⇒ app.slice 合格
```

⇒ **最近的合格祖先是 `app.slice`**（已启用 memory 控制器、无直属进程、可写）。
worker 组落成**单元组的兄弟**（`app.slice/stratix-worker-*`）⇒
**gateway 主进程与既有服务都不在受限组里**（验收口径 ④）。

选择规则写死在 `detectCgroupLimitAvailability()`：从 `/proc/self/cgroup` 的自身组**向上**找最近的
① `cgroup.subtree_control` 含 `memory` ② `cgroup.procs` 为空 ③ 可写 的祖先。

### 2.4 worker 怎么进组（改动面小的关键）

合同白名单不含 `node-process.ts`（那是 spawn 落地处），所以**不能**在 spawn 后按 pid 搬组。
本单的接缝选在 **bwrap 内层守卫脚本**（`pid-namespace-command.ts`，在白名单里）：

```
cg=$STRATIX_WORKER_CGROUP_PATH; unset STRATIX_WORKER_CGROUP_PATH;
if [ -n "$cg" ]; then [ -d "$cg" ] || { echo "stratix-cgroup-join-failed: …" >&2; exit 44; };
                    echo $$ > "$cg/cgroup.procs" || { echo "stratix-cgroup-join-failed: …" >&2; exit 44; }; fi;
exec "$@"
```

- 守卫跑在沙箱里，`$$` 是 **ns 内 pid**；内核按**写者的 pidns** 翻译 ⇒ 写进去的就是自己。
- 之后 `exec` 的命令与它的整棵子进程树**继承该组** ⇒ 限额只作用于 worker。
- 组目录由 **gateway 侧**（`task-execution.ts` → `cgroup-limit.ts`）在建组时写好 memory.max/high，
  经**环境变量**交给这一轮 spawn（argv 是给 CLI 看的，塞外来旗标会撞各家参数解析；环境变量是进程级私有通道）。
- 守卫读完就 `unset` ⇒ **CLI 侧看不到这个内部旋钮**。
- **进不去 ⇒ fail closed（exit 44 + stderr 标记）**：宁可这一轮不跑，也不让 worker 在无上限的组里跑。

**bwrap 的 argv 一个字节没改**（`PID_NAMESPACE_BWRAP_ARGS` 原样）——沙箱可见性实测足够：

```
$ bwrap --unshare-pid --unshare-uts --unshare-ipc --bind / / --proc /proc --dev /dev --die-with-parent \
    -- /bin/sh -c 'ls /sys/fs/cgroup | head -3'
cgroup.controllers
cgroup.max.depth
cgroup.max.descendants
```

即：非递归 `--bind / /` 之下 **cgroupfs 依然可见可写**（内核把 cgroup2 挂载点带进来了），
所以进组不需要给沙箱开新挂载面（不给 worker 多一分可见性）。

### 2.5 限额档位与配置面

| 项 | 缺省 | 依据 |
| --- | --- | --- |
| `memory.max` | **3 GiB** | 实测 worker 尖峰 ≈ +1.6 GiB（单元 1.95 → 4.02 GiB）⇒ 3 GiB ≈ 1.9× 实测峰值，正常 worker 不受影响，跑飞的会被打死 |
| `memory.high` | **2 GiB** | 超过就节流回收（worker 被「冻结」但不杀）⇒ 早于 max 给出压力信号 |
| `memory.oom.group` | `1` | max 超限时**整组**被杀（默认只杀一个 ⇒ CLI 本体可能还活着、任务半死不活地耗着） |

配置面（三条，任一可调）：

1. `STRATIX_WORKER_CGROUP_LIMIT=0|1`（总开关，缺省开）；
2. `STRATIX_WORKER_CGROUP_MEMORY_MAX` / `STRATIX_WORKER_CGROUP_MEMORY_HIGH`（支持 `3G` / `512M` / 纯字节）；
3. **运行时配置文件** `<dataDir>/worker-cgroup-limit.json`（`{enabled, memoryMaxBytes, memoryHighBytes}`）——
   **免重启**生效（防损开关要能立刻调，不该靠重启；重启本身就是一次事故现场）。

### 2.6 触发后怎么结算（不发明平行状态）

| 现象 | 内核行为 | 既有结算路径 |
| --- | --- | --- |
| 超过 `memory.high` | 该组被**节流**（worker 冻结，变慢） | 既有空闲/墙钟看门狗照旧判超时；worker 若仍有输出就只是变慢 |
| 超过 `memory.max` | OOM killer 杀进程（`oom.group=1` ⇒ 整组） | 传输层拿到**非零退出** ⇒ 既有 `nonzero_exit` 失败语义 |
| 守卫进不去组 | 守卫 exit 44 + stderr 标记 | 既有失败语义（CLI 非零退出），失败原因里带标记 |

**没有新增任务状态、没有新增失败码、没有改动 `task-service.ts` 的状态机**。
本单只在既有日志口补一条「为什么死的」痕迹。

### 2.7 留痕口径（不可静默）

统一前缀 `[worker-cgroup-limit]`，走 gateway 既有 logger 口（journald）：

| 事件 | 触发时机 | 文案要点 |
| --- | --- | --- |
| `applied` | 建组 + 设限成功 | 组路径 + memory.max + memory.high |
| `unavailable` | 平台不支持 / 无可写父组 / 建组失败 | **原因**（保持现状不设限，但必须看得见） |
| `disabled` | 配置显式关闭 | 关闭原因 |
| `join-failed` | 守卫没能进组 | 组路径（worker 无上限地跑 ⇒ 绝不能静默） |
| `triggered` | 限额被撞到 | `reason=oom_kill\|oom\|max\|high` + peak + events 计数 |
| `cleanup-failed` | 撤组失败 | 原因（空组不占内存，但也不假装撤掉了） |

## 3. 改动面（`git status --short` 实测）

```text
M  src/app/services/cli-transport/pid-namespace-command.ts
M  src/stratix-gateway/service/task-execution.ts
?? src/app/services/cli-transport/cgroup-limit.ts                 （新增限额模块，~640 行）
?? src/app/services/cli-transport/__tests__/cgroup-limit-guard.test.ts （新增守卫测试，30 例）
```

- `pid-namespace-command.ts`（+18）：守卫脚本加「进组」步骤 + 新增退出码 44 的语义说明。
  **bwrap argv、守卫脚本其余部分、原 argv 透传语义逐字未变**（既有合同单测全绿）。
- `task-execution.ts`（+32）：`createNodeCliTransportFactory` 的出口接上限额包装
  （CC 包装之外再包一层，两家一视同仁）；`NodeCliTransportFactoryOptions` 加 `dataDir`（配置文件落点）。
- `cgroup-limit.ts`（新增）：配置解析 / 可用性探测 / 建组 / 证据 / 撤组 / transport 包装。

**未触碰**：`rate-limit-breaker.ts`、`adapters/dsh.ts`、`adapters/openclaw.ts`、`task-service.ts`、
`packages/task-engine/**`、`scripts/start-gateway-verified.mjs`、`node-process.ts`（不在白名单 ⇒ 一行未动）。

## 4. 集成取证（真机原文）

### 4.1 取证方式与其边界（先说清楚，避免把证据吹大）

取证走的是**生产路径**，不是拼装玩具：
`createNodeProcessFactory({pidNamespace:true})`（生产工厂，真 bwrap + 真守卫）
→ `createTransportForCustomAgent(...)`（生产 runtime，事件语义 = 既有结算口径）
→ `wrapTransportWithWorkerCgroupLimit(...)`（**task-execution.ts 里调用的同一个函数**）。

**边界（如实标注）**：本次取证**没有**经由线上 gateway 的 MCP 派单流程 ——
线上 `stratix-autopilot.service` 跑的是**未含本单代码**的旧版本，而合同禁止重启宿主服务
（「不重启宿主 stratix-autopilot.service」）。因此「任务终态」一栏取的是**生产 runtime 的终态事件**
（既有失败语义的那一个），而不是 mission 面板上的任务行；状态机本身未改（见 §2.6）。

另有一处**非生产**动作：建组后补写 `memory.swap.max=0`。原因见 §4.4 注。

取证脚本本身是 `/tmp` 下的一次性探针（`scripts/**` 不在本单白名单 ⇒ **未入库**）；
报告里贴的全部是它的**命令原文输出**，任何人按 §4 的口径都能在宿主上复现同样的三段事实
（组路径 / memory.max 值 / 事件计数）。

### 4.2 触发用例（memory.max = 8 MiB，worker 申请 200 MiB）

```
=== 0. 现场 ===
本进程（gateway 侧取证者）所在 cgroup: /user.slice/user-1000.slice/user@1000.service/app.slice/openclaw-gateway.service
可用性探测: {"available":true,"reason":null,"method":"cgroupfs","parentPath":"/user.slice/user-1000.slice/user@1000.service/app.slice","parentMountPath":"/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice"}
=== 2. 派一轮低限额 worker（真实 bwrap + 真实守卫 + 真实 cgroup）===
=== 1. 已建组 ===
组路径(统一层级): /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23
宿主路径: /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23
memory.max=8388608 memory.high=8388608
  EVENT {"type":"error","message":"/tmp/stratix-cgroup-probe.sh 退出码 137","code":"nonzero_exit","deathChain":"{\"exit\":137,\"cat\":\"crash_exit\",\"at\":1797552894792,\"paths\":{\"driver\":\"miss\",\"cgroup\":\"na\",\"audit\":\"na\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=0;wall=0;reason=none\"}"}
=== 3. cgroup 原始证据 (/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23) ===
  memory.max = 8388608
  memory.high = 8388608
  memory.current = 8388608
  memory.peak = 8388608
  memory.events = low 0 | high 0 | max 37 | oom 1 | oom_kill 2 | oom_group_kill 1 | sock_throttled 0
  memory.swap.max = 0
  判定: triggered=oom_kill peak=8388608
=== 4. 撤组 ===
removed=true reason=null
=== 留痕（gateway 日志口）===
  [worker-cgroup-limit] applied cgroup=/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23 memory.max=8388608 memory.high=8388608
  [worker-cgroup-limit] triggered reason=oom_kill cgroup=/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23 peak=8388608 events.max=37 events.oom=1 events.oom_kill=2 events.high=0
=== 终态事件数: 1 ===
```

逐条对上验收口径：

| 要取的事实 | 证据 |
| --- | --- |
| **cgroup 路径** | `/user.slice/…/app.slice/stratix-worker-task_1797552253533_23`（与 gateway 单元组 `…/app.slice/stratix-autopilot.service` **同层兄弟**） |
| **memory.max 值** | `8388608`（8 MiB），读回一致 |
| **触发** | `memory.events`：`max 37 / oom 1 / oom_kill 2 / oom_group_kill 1`；`memory.peak` 精确停在 `8388608`（= max，一字节没超） |
| **任务终态（既有语义）** | runtime 终态事件 = `{"type":"error","code":"nonzero_exit","message":"… 退出码 137"}` —— 137 = 128+9(SIGKILL)，即内核 OOM 杀 ⇒ **走既有失败语义**，没有新状态/新失败码 |
| **事件留痕（带原因）** | `[worker-cgroup-limit] triggered reason=oom_kill … events.oom_kill=2` |

### 4.3 缺省档用例（memory.max = 3 GiB / high = 2 GiB，worker 用 1 GiB）

```
=== 1. 已建组 ===
组路径(统一层级): /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23
宿主路径: /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23
memory.max=3221225472 memory.high=2147483648
  EVENT {"type":"message","text":"ALLOC_OK_1073741824"}
  EVENT {"type":"done","exitCode":0,"text":"ALLOC_OK_1073741824","sessionId":null}
=== 3. cgroup 原始证据 (/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23) ===
  memory.max = 3221225472
  memory.high = 2147483648
  memory.current = 3072000
  memory.peak = 1088278528
  memory.events = low 0 | high 0 | max 0 | oom 0 | oom_kill 0 | oom_group_kill 0 | sock_throttled 0
  memory.swap.max = 0
  判定: triggered=none peak=1088278528
=== 留痕（gateway 日志口）===
  [worker-cgroup-limit] applied cgroup=/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23 memory.max=3221225472 memory.high=2147483648
```

⇒ **缺省防尖峰档不误伤正常 worker**：1 GiB 用量的 worker 正常跑完（`done` / exitCode 0），
peak 1.088 GiB < high 2 GiB，事件计数全 0。

### 4.4 一处必须写清的口径（swap）

本机有 **124 GiB swap**（`/swap/swapfile` 62.4G + `/dev/zram0` 62.4G）⇒ 超出 `memory.max` 的内存
**可以换出去而不触发 OOM**（实测：8 MiB 上限 + 200 MiB 申请 ⇒ `max 778` 次、`peak` 精确停在上限、
但 `oom 0 / oom_kill 0`，进程换页后跑完了）。

因此：

- **生产的硬墙是 `memory.max`**（它限的是 cgroup 的 RAM 占用，正是 P0 实测的那条曲线 `memory.current`）；
  换出行为由宿主 swap 兜底，**本单不额外封 `memory.swap.max`**（超出合同口径，且会把「慢」变成「死」）。
- 取证脚本额外写了 `memory.swap.max=0`，只为拿到**确定的**「内核打死」证据（否则证据依赖宿主机 swap 余量）。
- 常态下 worker 撞到上限的表现是**被冻结**（`memory.high` 节流，`events.high` 计数上涨），
  而不是被杀 —— 这正是任务合同写的「worker 被冻结/OOM kill」两种结局，都走既有结算。

### 4.5 「gateway 不受限」的真机核对

```
本进程（gateway 侧）所在 cgroup : /user.slice/user-1000.slice/user@1000.service/app.slice/openclaw-gateway.service
worker 受限组                    : /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1797552253533_23
单元组（gateway 真正所在）        : /user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
```

三者**互不包含**：受限组是单元组的兄弟，gateway 主进程与既有服务留在原组内。
守卫测试另钉住这条不变量（`受限组既不等于 gateway 所在的组，也不在它之下`）。

## 5. 验收

| 项 | 结果 |
| --- | --- |
| ① 守卫测试（文件名含 `cgroup-limit`） | `src/app/services/cli-transport/__tests__/cgroup-limit-guard.test.ts`：**30 例全绿**（含 2 例真机内核级取证） |
| ② 集成取证 | §4.2 / §4.3 / §4.5 —— cgroup 路径、memory.max 值、触发后终态事件、事件留痕，均为原文 |
| ③ `npm run typecheck` | 退出码 **0** |
| ④ 报告 | 本文件 + `reports/weak-model/task_1797552253533_23.md` |
| 既有合同单测（受影响面） | `pid-namespace-command` / `sandbox-ro` / `minimax-sandbox-writable` / `wake-adapter` / `delivery-gate-sandbox` / `chat-run-pid-namespace` / `cli-transport/__tests__`：**29 suites / 278 tests 全绿** |
| 全量 jest | **未跑**（按合同：由父会话合并前补跑） |

守卫测试覆盖的验收点（= 合同四条）：

| 合同口径 | 落点 |
| --- | --- |
| 限额组装参数正确 | `memory.max`/`memory.high`/`memory.oom.group` 写入后**读回一致**；守卫脚本含进组步骤与 exit 44 |
| 不可用回退留痕 | 非 Linux / 无 cgroup v2 / 无合格父组 / 建组失败 ⇒ 不设限 + `unavailable` 痕迹（含原因） |
| 触发结算走既有语义 | 事件流**逐字透传**（不改不吞）+ `triggered reason=…` 痕迹；守卫 fail closed 也是既有非零退出语义 |
| gateway 不受限 | 受限组 ≠ gateway 所在组，且不在其之下；探测挑的父组不含 gateway 单元组 |

## 6. 已知边界（如实标注，不吹大）

1. **上线需要重启一次 gateway**（新代码要进服务进程）。合同禁止本单重启宿主服务 ⇒ **上线动作留给父会话**；
   服务起来后限额即生效（缺省档）。
2. **`memory.swap.max` 未封**（§4.4）：worker 可以换页规避 OOM。硬墙（RAM）已封；换页轴未封是**取舍**，不是遗漏。
3. **openclaw 通道的形态**：网关路径下 `openclaw agent --message` 只是网关的客户端，**真正干活的 agent run 在网关那边**
   ⇒ 本单限的是客户端进程，不是网关侧的 agent run（嵌入式 exec 形态下则是整棵树，已被覆盖）。
4. **`deathChain` 里的 `cgroup` 字段仍是 `na`**：既有死亡取证模块（`death-evidence.ts`，不在白名单）没有把
   worker 的 cgroup 路径接进死亡归因链 ⇒ 本单的留痕走**独立**的 `[worker-cgroup-limit]` 痕迹，
   两套痕迹不合并（不越界改别人的文件）。后续单可考虑把 cgroup 路径并入 deathChain。
5. **父组选择依赖宿主形态**：本机命中 `app.slice`。换宿主（无 `app.slice`、unit 层级不同）时由探测自动重选；
   找不到合格父组 ⇒ 不设限 + 留痕（不静默）。

## 7. 红线遵守声明

| 红线 | 遵守情况 |
| --- | --- |
| 只改白名单文件 | ✅ 改动 4 个文件，全部在白名单内（`task-execution.ts` / `pid-namespace-command.ts` / `cli-transport/` 下新增 2 个） |
| 禁改 `rate-limit-breaker.ts` / `adapters/dsh.ts` / `adapters/openclaw.ts` / `task-service.ts` | ✅ 一行未动（`git status --short` 可核） |
| 禁改 `packages/task-engine/**` | ✅ 一行未动（`npm run typecheck` 只构建它，不改它） |
| 禁改 `scripts/start-gateway-verified.mjs` | ✅ 一行未动 |
| 不 push / 不开 PR / 不 merge | ✅ 未执行任何远端动作 |
| 不重启宿主 `stratix-autopilot.service` | ✅ 未重启；取证用的是独立探针进程，探针 scope 与探针 cgroup 用完即清（`removed=true`，无残留） |
| 不伪造测试 / 视觉证据 / 模型身份 | ✅ 真机证据全部是命令原文输出；无视觉任务；本单未读取自身模型标识以外的身份信息 |
| 复用既有状态机，不发明平行状态 | ✅ 结算走既有 `nonzero_exit` / 超时语义；未新增任务状态或失败码 |
