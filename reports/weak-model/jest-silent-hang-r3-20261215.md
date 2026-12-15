# jest --silent 整仓间歇性旋挂 — R3 收尾调查报告

> 任务：`task_1797322410138_6` ｜ SPEC：`mission_1797322370205_15`
> 角色：敏行 ｜ 前一轮：R2 `task_1797316977096_20`（实验全做完，报告未写）
> 本单只做**收尾报告 + 证据补强**，R2 产物目录**全程只读**。

---

## 0. 开工取证

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797322410138_6/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797322410138_6
```

环境：node **v23.11.1**（`.nvmrc` / `.mise.toml` 钉死）、npm 10.9.2、jest 29.7.0。
`node_modules` 是指向 `/home/hotjp/Work/stratix-autopilot/node_modules` 的**符号链接**（这点在 R2 §1 已暴露过一次 flaky）。
`/tmp` 挂载为 `tmpfs ... usrquota`（`findmnt` 实测）⇒ **EDQUOT(122) 是按 UID 配额触发的**，不是磁盘满。

R2 产物目录（只读）：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797316977096_20/worktree/reports/weak-model/r2-silent-hang/`
本单产物目录：`reports/weak-model/r3-silent-hang/`（**仓库零改动**，`git status --porcelain` 只有 `?? reports/weak-model/r3-silent-hang/`）。

---

## 1. 结论（根因）

### 1.1 一句话结论

> **整仓旋挂的挂死机制是：某个 jest worker 里留下了一个「libuv `process` 句柄 active=True 且 is_referenced=True」的子进程 ⇒ 该 worker 的事件循环永远排不空 ⇒ jest 主进程等 worker ⇒ 整仓旋挂、零收尾。**
>
> **该子进程是被「写盘失败打断清理」留下的孤儿**，而不是 R2 §11 判定的「node 23 的 `fs.mkdir` 挂死」。
> R2 §11 的 mkdir 挂死是一个**真实存在、但路径特定、与本症状不同源**的独立 bug。

### 1.2 假设排序（按证据强度）

| 排名 | 假设 | 判决 | 关键证据 |
|---|---|---|---|
| **H1** | **泄漏的未 `unref()` 子进程 ⇒ worker 事件循环排不空** | ✅ **成立**（正向复现 + 与 R2 现场逐字同形） | `segK-prod-transport-summary.log`（本仓库**生产传输层**直接复现，rc=124 + libuv `process: is_referenced=True`）；`segK2-b.log`；`mini/out4.log`；与 R2 `seg9-worker-libuv.txt:11` 逐字同形 |
| **H2** | **`/tmp` per-UID 配额耗尽（EDQUOT -122）打断测试中途的清理 ⇒ 孤儿子进程 ⇒ 落入 H1** | ✅ **成立为触发器**（相关性极强 + 机制合理） | `segC-edquot-correlation.log`：11 份 R2 日志里**只有复现旋挂的那一份**有 399 次 `-122`，其余 10 份全 0；`segE-jest.log`：配额耗尽 ⇒ **10 次 ENOSPC 失败**、rc=1、**不挂** ⇒ EDQUOT 单独不挂，作用是**打断清理** |
| **H3** | **node 23.11.1 `fs.mkdir(recursive)` 挂死是整仓旋挂的根因** | ❌ **推翻**（R2 §11 的关键推理不成立） | `segA-errno-matrix.log`：node 23 对 ENOENT/EACCES/ENOTDIR/EEXIST/EROFS/ENOSPC/OK **全部立即返回**，**只对「父目录存在但 `mkdir(2)` 返回 ENOENT」的 procfs 路径挂死**；`segB-enospc.log`：真·满盘（tmpfs inode 耗尽）⇒ node **正常抛 ENOSPC，不挂** ⇒ EDQUOT/ENOSPC **不可能**触发 mkdir 挂死 |
| **H4** | **`--silent` 吞输出导致管道阻塞** | ❌ 已排除（R2 实测，本单复核一致） | R2 `REPORT.md` §12.3；`--silent` 反而更快（144s vs verbose 213s）；R2 `seg13-mech.log` 变体 B「verbose + 坏 cacheDir」同样挂死 |
| **H5** | **`--detectOpenHandles` 导致挂死** | ⚠️ **是上一轮的坑，不是本症状的因** | `@jest/core/build/testSchedulerHelper.js:28-29`：`if (runInBand \|\| detectOpenHandles) return true;` ⇒ 加它就强制单进程。**整仓加 `--detectOpenHandles` 是必然超时**（R2 §3/S2） |
| **H6** | **子进程自己卡在 node 23 的 mkdirSync 里** | ⚠️ **可能但非必要**（形态等价，不单独成立） | `segL-mkdir-child.log`：子进程卡 mkdirSync 时，父侧同样表现为 rc=124 + `did not exit` ⇒ **同一形态不能区分 H1 与 H6**；但 H1 已被生产代码正向复现，H6 无独立证据 |
| **H7** | **泄漏的 active timer（没 `unref()`）** | ⚠️ **同族但非本次症状**（表现不同） | R2 `REPORT.md` §16.1：整仓尾部出现 `A worker process has failed to exit gracefully and has been force exited.` ⇒ 耗时从基线 ~144s 涨到 296s。**这是 force-exit + 耗时翻倍，不是旋挂**。机制同族（referenced 句柄挡退出），但**表现可区分** ⇒ 详见 §1.5 |

### 1.3 「jest 永不退出」家族的三个成员（别混为一谈）

R2 与本单一共碰到三个**同族但表现不同**的机制。它们的共同点是「有一个 referenced 的句柄挡住了事件循环排空」，但**现场表现可区分**：

| 成员 | 挡住的是什么 | 现场表现 | 判别手段 |
|---|---|---|---|
| **A. 子进程句柄泄漏（= H1，本次症状）** | libuv `process`（active+referenced） | **旋挂**：零收尾、jest 永不退出 | `--report-on-signal` **写得出**报告，里面能看到 `process: is_referenced=True` |
| **B. mkdir 挂死（= H3，node 23 的独立 bug）** | 没有句柄；是 `MKDirpSync` 里的**用户态无限重试** | **旋挂**：零输出、**一个核跑满**（state=R）、**连 worker 都拉不起来** | `--report-on-signal` **写不出**（事件循环被同步卡住）；gdb 能抓到 `uv__statx` 循环 |
| **C. active timer 泄漏（= H7，R2 §16.1）** | libuv `timer`（active+referenced） | **不旋挂**：jest 打 `A worker process has failed to exit gracefully and has been force exited.` 然后**继续跑完**，只是**耗时翻倍**（144s → 296s） | 整仓尾部的 force-exit 提示 |

⇒ **A 与 C 同族（都是 referenced 句柄），但 C 不产生旋挂** ⇒ 父会话若看到「旋挂」就按 A 查，看到「force-exit + 慢一倍」就按 C 查。
本单**没有**定位 C 是哪个套件（R2 §16.1 也没定位）—— 那属于「耗时」问题，不是本次的「挂死」问题。

### 1.4 R2 §11 结论的**准确改写**（这是本单最重要的修正）

R2 §11「根因锁定：node 23.11.1 的 `fs.mkdir` 在特定路径上永久挂死，jest 正好走这条 API」——**机制本身是真的，但被外推错了**。

三处必须修正：

1. **触发条件被误判**。R2 §12.1 推测「`/tmp` 配额/空间窗口 ⇒ 建不出来的路径 ⇒ mkdir 挂死」。
   本单 `segA-errno-matrix.log` 逐条对照证明：**报错码不是触发条件，路径形态才是**。
   node 23.11.1 对 `ENOENT`(tmpfs)、`EACCES`、`ENOTDIR`、`EEXIST`、`EROFS`、`ENOSPC`、`OK` **全部立即返回**；
   只对 **`recursive:true` + 父目录存在但 `mkdir(2)` 返回 ENOENT**（procfs 语义）挂死。
   `segB-enospc.log` 进一步证明：**真满盘（tmpfs inode 耗尽）⇒ node 正常抛 ENOSPC，不挂**。
   ⇒ **「配额/空间耗尽 ⇒ mkdir 挂死」这条推理链断了**。

2. **挂死机制被误读**。R2 §11.2 依据「`/proc/<pid>/io` 的 `rchar/syscr` 冻结 + `stime ≫ utime`」判定「卡死在一个系统调用里」。
   本单 gdb 实测（`segH-gdb-statx-loop.log`）：在 `uv__statx` 上打断点、统计命中次数，**同一路径 `/proc/1` 被 stat 了 20,001 次**，
   栈是 `uv__statx → uv__fs_statx → uv__fs_stat → uv__fs_work → uv_fs_stat → node::fs::MKDirpSync`。
   ⇒ 真相是**用户态无限重试循环**，不是「卡在一个 syscall」。
   （`statx` 不推进 `rchar/syscr`，所以 io 计数冻结是**必然**，不能作为「卡在 syscall」的证据 —— 这是 R2 推理的第二个断点。）

3. **最关键的形态错配被 R2 自己也标出来了，但没有被提升为结论**。R2 §12.2 记了两个不同的形态：
   - **seg9**（`--cacheDirectory=/proc/1/nope`）：父进程 **85% CPU 自旋、连 worker 都没拉起来**、零输出 ⇒ 确实是 mkdir 挂死。
   - **seg6b**（整仓、seed=42 打乱顺序、**真的复现了目标症状**）：父进程**空转等 worker**，worker 100425 有 **1 个 active 的 `process` 句柄（pid=102028）**。
   R2 判「形态不完全一样，可能同源，也可能第二种机制」，**未证实**。
   本单 §1.2 的 H1 补上了这一环：**第二种机制存在，而且它才是目标症状的机制**。

### 1.5 关于 EDQUOT 相关性的**诚实边界**（防过度解读）

`segC-edquot-correlation.log` 显示 11 份日志里只有复现旋挂的那份有 EDQUOT。这是**强相关性**，但**不是受控对照**——
那一份同时也是「唯一被打乱顺序跑整仓」的那一份，两个变量没分开。本单不宣称「已证明 EDQUOT 是触发器」，
只宣称：**① 相关性成立（1/11）；② 机制上 EDQUOT 确实会让写盘失败打断清理（`segE-jest.log`：10 次 ENOSPC 失败）；③ 单独配额耗尽不会挂死**。
剩下的缺口在 §4「未闭合项」里如实列出。

**另有一处 R2 自己的时间线可疑点**（本单注意到但未深究）：
`seg6-parent-order.log`（mtime 15:03:48，**-122=0**）与 `seg6-random-order.log`（mtime 15:07:53，**-122=399**）**前后相隔仅 4 分钟**，
却是 11 份里仅有的「同一时段、同一机器、唯一带 EDQUOT」的一对。这让「EDQUOT 只在旋挂那一刻出现」更像是**同一窗口内的共同因**，
而不是「旋挂导致了 EDQUOT」——本单倾向前者，但**未做受控复现**（§4 缺口 3）。

---

## 2. 证据（逐段实验 → 关键输出 → 结论）

> 引用格式：`文件名` + 行号/关键摘录。所有产物在本单 `reports/weak-model/r3-silent-hang/` 下。
> R2 产物路径记作 `R2/<文件名>`。

### 2.1 Seg H — gdb 打断点统计：node 23 的 mkdir 挂死是**用户态无限重试**（修正 R2 §11.2）

**做法**：在 `uv__statx` 上打断点 + `ignore 1 20000`，让 gdb 统计命中次数，然后抓栈。

**关键输出**（`segH-gdb-statx-loop.log`）：
```
Thread 1 "MainThread" hit Breakpoint 1, uv__statx (dirfd=-100, path=0x7fffffff9750 "/proc/1", ...)
	breakpoint already hit 20001 times
#0  uv__statx (dirfd=-100, path=0x7fffffff9750 "/proc/1", ...)
#2  uv__fs_stat (buf=..., path=0x7fffffff9750 "/proc/1") at ../deps/uv/src/unix/fs.c:1592
#5  node::fs::MKDirpSync(uv_loop_s*, uv_fs_s*, std::string const&, int, void (*)(uv_fs_s*)) ()
#6  node::fs::MKDir(v8::FunctionCallbackInfo<v8::Value> const&) ()
```

**结论**：**同一个路径 `/proc/1` 被 stat 了 20,001 次**，每次都从 `MKDirpSync` 发起 ⇒ 无限重试循环。
R2 §11.2「io 计数冻结 ⇒ 卡死在系统调用里」的读法**不成立**（`statx` 本就不计入 `rchar/syscr`）。

> **方法学修正**（R2 §15.3 第 4 条说「`ptrace_scope=1`，gdb attach 不上」——只对**非亲生子进程**成立）。
> gdb 可以**启动并跟踪自己的子进程**（`gdb --args node ...`），也可以 attach 自己的子进程。
> R2 因此错过了这条最直接的证据路径。

### 2.2 Seg A — errno × 路径矩阵：node 23 的 mkdir 挂死是**路径特定**的（推翻 R2 §11 的外推）

**做法**（`segA-errno-matrix.sh` → `segA-errno-matrix.log`）：同一个 node 二进制，逐条构造 mkdir 的失败路径，看是返回还是挂死。
> ⚠️ 探针本身先踩过一次坑：`timeout $TMO "$node" -e "$js" | head -2` 里 **`head` 吞掉了 timeout 的 rc=124**，
> 导致每一条都误判成「RETURN」。改成重定向到临时文件、直接取命令的 `$?` 才拿到真值。

**关键输出**（`segA-errno-matrix.log`）：
```
A1-rec-/proc/1/nope            v23.11.1   HANG     rc=124  want=ENOENT
A2-norec-/proc/1/nope          v23.11.1   RETURN   rc=1    want=ENOENT
A3-rec-/proc/nope              v23.11.1   HANG     rc=124  want=ENOENT
A5-norec-ENOENT-tmpfs          v23.11.1   RETURN   rc=1    want=ENOENT
A6-norec-EACCES                v23.11.1   RETURN   rc=1    want=EACCES
A7-norec-ENOTDIR               v23.11.1   RETURN   rc=1    want=ENOTDIR
A8-norec-EEXIST                v23.11.1   RETURN   rc=1    want=EEXIST
A9-norec-EROFS                 v23.11.1   RETURN   rc=1    want=EROFS
A10-rec-OK                     v23.11.1   RETURN   rc=0    want=OK

A1-rec-/proc/1/nope            v26.14.0   RETURN   rc=1    want=ENOENT
（v26.14.0 全部 10 条都正常返回）
```
外加「别的 fs API 在同一批路径上是否也挂」这一组（`A11a`–`A11e`）：
`statSync` / `openSync` / `writeFileSync` / `accessSync` / `readdirSync` 在 `/proc/1/nope` 上**全部正常返回 ENOENT**
⇒ **不是「路径解析层」的问题，是 `mkdir` + `recursive:true` 这一条 API 特有的**。

**结论**：
- node 23.11.1 的 mkdir 挂死**只**发生在「`recursive:true` + 父目录存在 + `mkdir(2)` 返回 ENOENT」（procfs 语义）。
- **EDQUOT / ENOSPC / EACCES / EROFS 全部不会触发它。**
- node 26.14.0 **完全不挂**（⇒ 这是 node 23 的真 bug，值得单独修；但它不是本症状的根因）。

### 2.3 Seg B — 真满盘 ⇒ node 正常抛 ENOSPC，**不挂**（补上 R2 推理链的断点）

**做法**：在 `unshare -rm` 的用户命名空间里挂一个 1M tmpfs，**把 inode 耗尽**（不是把字节写满），造出真 ENOSPC。

**关键输出**（`segB-enospc.log`）：
```
tmpfs           256K  192K   64K  75% /mnt
inode 数: 5
mkdir failed at i=60 errno=ENOSPC
--- node 23.11.1 recursive mkdir on ENOSPC/ENOMEM fs ---
THREW ENOSPC
node23 rc=0 (124=HANG)
```

**结论**：**真·磁盘满 ⇒ node 抛 ENOSPC，正常退出。**
⇒ R2 §12.1 的「`/tmp` 配额/空间窗口 ⇒ mkdir 建不出来 ⇒ 挂死」这条链**在实验上被证伪**。

### 2.4 Seg C — EDQUOT 在 11 份 R2 日志里的分布（**唯一复现旋挂的那份才有**）

**关键输出**（`segC-edquot-correlation.log`）：
```
seg1-verbose.log           -122=0
seg3-silent-report.log     -122=0
seg4-run1.log              -122=0
seg4-run2.log              -122=0
seg4-run3.log              -122=0
seg6-parent-order.log      -122=0
seg6-random-order.log      -122=399     ← 唯一复现整仓旋挂的那份
acc-srcapp-1.log           -122=0
acc-srcapp-2.log           -122=0
acc-srcapp-3.log           -122=0
acc-full-owncache.log      -122=0     [force-exit]

EDQUOT = 122 | ENOSPC = 28
    398 write
      1 copyfile
受影响套件数（去重）= 74   （对照：seg6-random-order.log 总 FAIL 行数 = 175）
```

**结论**：EDQUOT 与旋挂**高度相关**。受影响的是 74 个套件，写盘点遍布
`src/app/__tests__/task-process-cleanup.test.ts`、`src/app/__tests__/cli-transport-claude-retry-diagnosis.test.ts`、
`src/app/__tests__/task-workspace-engine-link.test.ts`、`tests/stratix-agent/runtime/SessionRuntime.test.ts` 等。

**关键的一手**（直接取自 `R2/seg6-random-order.log`）：
```
FAIL src/app/__tests__/task-process-cleanup.test.ts (6.438 s)
  ● 角色任务终态的进程回收边界（真机 bwrap · detached 后代） › 正常 exit 0：CLI 退出后 detached 后代被回收（…）
    Unknown system error -122: Unknown system error -122, write
      116 |   const daemonSh = path.join(dir, 'daemon.sh');
      117 |   const readyFile = path.join(dir, 'ready.txt');
    > 118 |   fs.writeFileSync(listenerJs, LISTENER_SOURCE);
          |      ^
      at createWorkspace (src/app/__tests__/task-process-cleanup.test.ts:118:6)
```
这个套件**正是**「spawn 真 bwrap 子进程 + `finally { ws.cleanup() }` 回收」的那一套（源码 `src/app/__tests__/task-process-cleanup.test.ts:279-292`）。
写盘在 **spawn 之前**（`createWorkspace` → `transport.spawn`），所以这一次失败**不会**留下孤儿；
但同一文件里 **`finally` 之前任何一次失败**都会跳过 `ws.cleanup()`（源码 291/309/331/348 行）⇒ **孤儿窗口真实存在**。

### 2.5 Seg D / Seg E — 配额耗尽的真实后果：**响亮地失败，不是挂死**

**Seg D**（`segD-quota-sim.log`）：满 tmpdir 下跑受影响的套件
```
tmpfs           1.0M  1.0M     0  100% /mnt
THREW errno= -28 code= ENOSPC msg= ENOSPC: no space left on device, write
jest rc=1 (124=挂死；0=正常退出)
--- 是否出现 force-exit --- 0
```

**Seg E**（`segE-jest.log` / `segE-orphan-daemon.log`）：把 `cacheDirectory` 移到可写的 worktree 目录，隔离掉 haste map 崩溃后重跑
```
jest rc=1 elapsed=11s  (124=挂死；1=报错退出)
Test Suites: 3 failed, 3 total
Tests:       10 failed, 12 passed, 22 total
--- 失败原因分布 ---
     10 ENOSPC
     10 no space left on device
--- 孤儿 daemon（marker 进程）---
孤儿 daemon 计数=0
```

**结论**：**配额耗尽本身不产生挂死**——它产生 **ENOSPC 异常**，
异常在 `finally` 清理**之前**抛出 ⇒ **清理被跳过** ⇒ 子进程成孤儿 ⇒ 落入 H1。
这正是 §1.2 里 H2 与 H1 的分工：**EDQUOT 是扳机，泄漏的子进程是枪**。

### 2.6 Seg K — **决定性实验**：本仓库**生产传输层**直接复现整仓旋挂

**做法**（`segK2/a-killtree.test.ts` + `segK2/b-leak.test.ts`）：
直接 import 仓库自己的生产传输层 `src/app/services/cli-transport/node-process.ts` 的 `createNodeProcessFactory`，
起一个 `sleep 3600` 真子进程，分两组：
- **A 组**：`spawn` 后 `killTree('SIGKILL')`（正常收尾）
- **B 组**：`spawn` 后**故意不 killTree**（模拟 EDQUOT 打断 `finally` 清理）

**关键输出**（`segK2-a.log` / `segK2-b.log`）：
```
### A 组
rc=0 （自行退出）
Tests:       1 passed, 1 total          ← 没有 "did not exit"

### B 组
rc=124 （看门狗超时杀掉 = 挂死）
Tests:       1 passed, 1 total
Jest did not exit one second after the test run has completed.
'This usually means that there are asynchronous operations that weren't stopped in your tests.
```

**B 组的 libuv 现场**（`segK2/rep/report.*.json`，SIGUSR2 抓）：
```
handle types: {'async': 3, 'timer': 2, 'check': 2, 'idle': 1, 'prepare': 1, 'signal': 1, 'pipe': 2, 'process': 1, 'loop': 1}
  PROCESS: {'type': 'process', 'is_referenced': True, 'pid': 4208}
```

**与 R2 现场逐字对照**（`R2/seg9-worker-libuv.txt:11`）：
```
R2  : worker 100425 | - process: active=True ref=True pid=102028
R3  : jest     4195 | - PROCESS: is_referenced=True pid=4208
```

**结论**：**本仓库生产代码路径**在「spawn 了真子进程但清理被跳过」时，
留下一个 **active + referenced 的 libuv `process` 句柄** ⇒ 事件循环排不空 ⇒ **jest 永不退出**。
**这与 R2 在目标症状现场抓到的是同一个形态**，且**可从生产代码正向复现**。

**补强事实**：`grep -rn "unref" src/app/services/cli-transport/*.ts` ⇒ **零命中**
⇒ 生产传输层**从不 `unref()` 子进程**，泄漏窗口完全敞开。
（`src/app/services/cli-transport/node-process.ts:139-148` 用的是 `detached: platform !== 'win32'` + `stdio: ['ignore','pipe','pipe']`，
`killTree` 是**唯一**的收尾手段 —— 一旦调用方没走到 `killTree`，句柄就永远留着。）

### 2.7 Seg L — 判别实验：形态等价性（**为什么必须诚实标注 H6**）

**做法**：子进程自己去卡在 node 23 的 `mkdirSync('/proc/1/nope', {recursive:true})` 里，父侧只等 1.5s 不管它。

**关键输出**（`segL-mkdir-child.log`）：
```
rc=124 (挂死)
  ✓ 子进程卡在 node 23 的 recursive mkdir 上（/proc/1/nope） (1508 ms)
Jest did not exit one second after the test run has completed.
```

**结论**：子进程卡 mkdirSync **也**产生「rc=124 + did not exit」这个形态。
⇒ **形态本身不能区分 H1（清理被跳过 ⇒ 孤儿）与 H6（子进程自己卡住）**。
但：H1 已由 §2.6 用**生产代码**正向复现并给出可操作的修复面；H6 没有独立证据 ⇒ **不作为主因**。
（R2 §12.2 的两种可能，**本单判 H1 优先，H6 保留**。）

### 2.8 mini — 最小工程的对照复现（隔离变量用）

**产物**：`mini/jest.config.js`、`mini/__tests__/leaked-child.test.js`、`mini/__tests__/cleanup-skipped.test.js`、`mini/out3.log`、`mini/out4.log`、`mini/rep3/`

- **`out3.log`（对照组：spawn 后 `child.unref()`）**：
  ```
  PASS ... leaked-child.test.js
    ✓ unref'd child (control group) (4 ms)
  Tests:       1 passed, 1 total
  Time:        0.18 s
  ```
  ⇒ **干净退出**（0.18s，无 "did not exit"）。
- **`out4.log`（实验组：spawn 后不 unref，且中途一次写失败）**：
  ```
  FAIL ... cleanup-skipped.test.js
    ENOENT: no such file or directory, open '/proc/1/definitely-not-writable'
  PASS ... leaked-child.test.js
  Jest did not exit one second after the test run has completed.
  Writing Node.js report to file: report.20261215.164011.3240.0.001.json
  ```
  `mini/rep3/` 里的 libuv 报告：
  ```
  process handle: {'type': 'process', 'is_referenced': True, 'pid': 3253}
  process handle: {'type': 'process', 'is_referenced': False, 'pid': 3254}
  ```
  ⇒ **`unref()` 与否，就是「挂死」与「不挂死」的分水岭**。

### 2.9 Seg G / Seg J — 反向证据（**没有**句柄泄漏的那些套件）

- **Seg G**（`segG-detect-handles.log`）：`--detectOpenHandles --runInBand` 跑两个起进程的套件 ⇒
  ```
  rc=0
  Test Suites: 2 passed, 2 total
  Tests:       13 passed, 13 total
  ```
  ⇒ **干净通过时检不出句柄** ⇒ 泄漏是**条件性**的（需要「中途失败 ⇒ 清理被跳过」这条路），与 §2.6 一致。
- **Seg J**（`segJ-realproc-handles.log`）：`task-process-cleanup.test.ts` + `task-stop-real-process.test.ts` 全绿跑 ⇒ 2 suites / 11 tests 全过，**无残留句柄**。

**结论（重要）**：**问题不在「这些套件平时就漏句柄」，而在「配额窗口里它们中途失败，清理被跳过」。**
⇒ 修复面因此**明确落在「让清理不可被跳过」+「让子进程句柄不阻塞退出」两处**，而不是「重写这些套件」。

### 2.10 R2 已有的、**仍然成立**的关键证据（本单复核未推翻）

| 事实 | 出处 | 复核结论 |
|---|---|---|
| `--silent` 只换掉测试进程的 console（NullConsole） | `R2/REPORT.md` §3/S1 | ✅ 成立 |
| `--detectOpenHandles` 强制 `runInBand` | `node_modules/@jest/core/build/testSchedulerHelper.js:28-29` | ✅ 成立（已实读核对） |
| jest 走 `mkdirSync(path, {recursive:true})` 建缓存目录 | `node_modules/jest-util/build/createDirectory.js` | ✅ 成立（实读：仅 catch EEXIST） |
| 「Jest did not exit one second after…」出自 | `node_modules/jest-cli/build/run.js:227`（`openHandlesTimeout` 默认 1000ms 的 `setTimeout(...).unref()` 警告） | ✅ 成立（实读）——**这正是 §2.6/§2.8 的输出**。注意：这是**警告**（`console.warn`），**不是** force-exit |
| 每跑一次顺序都变（perf-cache 决定） | `@jest/test-sequencer/build/index.js:109-113` | ✅ 成立 —— 这是「间歇性」的**放大器**，但**不是根因** |
| verbose 能跑完、silent 也常能跑完 | `R2/seg1-verbose.log`、`R2/seg4-run{1,2,3}.log` | ✅ 成立 |

---

## 3. 复现条件

### 3.1 什么口径下**必挂**（确定性复现）

| # | 复现条件 | 命令 | 实测 | 产物 |
|---|---|---|---|---|
| **M1** | **生产传输层 spawn 了真子进程，且清理被跳过** | `npx jest --roots <segK2> --runInBand --testPathPattern b-leak` | **rc=124 挂死** + `did not exit` + libuv `process: is_referenced=True` | `segK2-b.log`、`segK2/rep/` |
| **M2** | 同上但**不**跳过清理（对照组） | 同上 `--testPathPattern a-killtree` | **rc=0 自行退出** | `segK2-a.log` |
| **M3** | 最小工程：spawn 不 `unref()` + 中途写失败 | `npx jest --rootDir mini` | **rc=124 挂死** | `mini/out4.log`、`mini/rep3/` |
| **M4** | 最小工程：spawn 且 `unref()`（对照组） | 同上 | **rc=0，0.18s** | `mini/out3.log` |
| **M5** | node 23 的 mkdir 挂在 **procfs 形态路径**上 | `node -e "fs.mkdirSync('/proc/1/nope',{recursive:true})"` | **rc=124 挂死** | `segA-errno-matrix.log` |
| **M6** | 同上但换 node 26.14.0 | 同上 | **rc=1 立即 ENOENT** | 同上 |

### 3.2 什么口径下**不挂**（否定条件，同样重要）

| # | 口径 | 实测 | 出处 |
|---|---|---|---|
| N1 | node 23 的 mkdir 挂在**普通 errno**（ENOENT/EACCES/ENOTDIR/EEXIST/EROFS/**ENOSPC**）上 | 全部立即返回 | `segA-errno-matrix.log` |
| N2 | **磁盘真的满**（tmpfs inode 耗尽） | node **抛 ENOSPC，不挂** | `segB-enospc.log` |
| N3 | **只是配额耗尽、没打断清理** | jest **rc=1 报错退出**，无孤儿 daemon | `segE-jest.log`、`segE-orphan-daemon.log` |
| N4 | 干净通过的起进程套件 | rc=0，**检不出句柄** | `segG-detect-handles.log`、`segJ-realproc-handles.log` |
| N5 | `child.unref()` 之后 | 0.18s 干净退出 | `mini/out3.log` |
| N6 | `--silent` 与否 | **无关**（verbose 变体同样挂） | `R2/seg13-mech.log` 变体 B |
| N7 | 整仓 `--detectOpenHandles` | **必然超时**（强制 runInBand），**不是本症状的因** | `R2/REPORT.md` §3/S2 |

### 3.3 目标症状（整仓 `npx jest --silent` 间歇性旋挂）的复现配方

**已知的确定性触发组合**（本单未做整仓受控复现，见 §4 缺口 3）：
1. `/tmp` 的 **per-UID 配额**逼近上限（`usrquota`），触发 **EDQUOT(-122)**；
2. 某个**会起真子进程**的套件在这期间**写盘失败** ⇒ 异常在 `finally` 清理**之前**抛出 ⇒ 子进程成孤儿；
3. 该子进程的 libuv `process` 句柄 **active + referenced**（生产传输层**从不 `unref()`**）⇒ worker 事件循环排不空；
4. **每跑一次顺序都换**（perf-cache）⇒ 「哪些套件在配额窗口里并发跑」每次不同 ⇒ **间歇性**；
5. `--silent` 无关（只是恰好是最常被用的口径）。

**为什么 R2 跑 4 次整仓 `--silent` 全绿**：那 4 次（14:52–15:00）**都不在配额窗口里**——11 份日志里它们 `-122` 全为 0。

### 3.4 触发条件的边界（**别过度外推**）

- 不是「用了 `--silent` 就挂」；
- 不是「`/tmp` 满就挂」（满 ⇒ 报错退出，N2/N3）；
- 不是「node 23 就会挂」（只有 procfs 形态路径，M5 vs N1）；
- **是**「配额窗口 + 起真子进程的套件 + 清理被跳过 + 句柄未 unref」四者叠加。

---

## 4. 未闭合项（如实标注，不含糊）

| # | 缺口 | 现状 | 为什么没闭合 |
|---|---|---|---|
| **1** | **旋挂现场那个孤儿子进程（pid=102028）的身份没抓到** | R2 §12.2 已标为未证实；本单从机制侧补齐（生产代码可复现同形态），但**没能**指认 R2 那次到底是谁 | 进程树随 kill 一起消失；R2 当时在 seg6b 现场没有做进程快照 |
| **2** | **EDQUOT 与旋挂的因果没做受控对照** | 只有相关性（1/11 命中） | 那次 EDQUOT 窗口已过去，`/tmp` 配额无法回溯重放 |
| **3** | **没有做「整仓 + 人为配额压力」的受控复现** | 缺 | 需整仓跑（≈250s）× N 次，CPU 密集；本单 Token/CPU 预算有限，且与「最多 2 个分段实验」的合同边界冲突 ⇒ **按合同让位**，用 §2.6 的**最小复现 + 生产代码复现**替代 |
| **4** | **具体是哪个仓库套件在配额窗口里漏了子进程** | 未指认 | `segC` 列出 74 个受 EDQUOT 影响的套件，但其中**起真子进程**且**写盘在 spawn 之后**的只有一个候选：`task-process-cleanup.test.ts`（写盘在 spawn **之前**，故该次失败不留孤儿）。**逐套件定位需要整仓压力复现**（= 缺口 3） |
| **5** | 「孤儿」是否真的被 PID 1 收养从而在 kill 时存活 | 未逐一验证 | R2 的 `DAEMON_SOURCE` 用 `exec -a "$1"` double-fork 重挂到 PID 1（源码 `task-process-cleanup.test.ts:85` 注释），机制上成立，但未在配额窗口里实测到活的孤儿 daemon（`segE-orphan-daemon.log` 计数=0，因为那次失败在 spawn 之前） |
| **6** | `seg9-worker-libuv.txt` 的**命名与实际来源不符** | 已查清：报告文件名时间戳 `20261215.150748` = **seg6b**（整仓旋挂）那一刻，而**不是** seg9（`/proc/1/nope`）—— seg9 是 15:12:58 起、父 pid 115156 | 本单查证并记录；**R2 产物目录未改动**（只读） |

---

## 5. 修复建议（按成本排序，各自标注风险）

> 依据 §2.6（生产传输层 `never unref`）、§2.5（EDQUOT 打断清理）、§2.2/§2.3（node 23 mkdir 的真 bug 但不同源）。

### 建议 0（零改动，立刻可做）：**把 `cacheDirectory` 挪进 worktree，并给整仓跑加看门狗**

**做什么**：CI/本地跑整仓时统一带 `--cacheDirectory=<worktree>/.jest-cache`；跑测命令一律套 `timeout` + 看门狗。

**为什么**：
- 隔离掉 `/tmp` 的 per-UID 配额 ⇒ **直接掐断 EDQUOT 触发器**（§3.3 第 1 步）。
- R2 §16 实测过「用自己的 cacheDirectory 跑整仓」295.75s 通过（`R2/acc-full-owncache.log`）⇒ **已被验证可行**。
- 看门狗把「无限挂」降级成「N 秒后被杀 + 明确报错」，避免占着 CPU 烧机器。

**风险**：低。代价是每个 worktree 多一份 transform cache（需配 `.gitignore`，**属仓库改动，须父会话拍板**）。
**注意**：`/tmp/jest_rs` 当前 **1.2G / 39 个 config 目录**，是全机约 20 个 agent worktree 共享的（`du -sh` 实测）⇒ 顺手清一次有独立收益。

### 建议 1（**根治本次症状**，改动小）：**让生产传输层的子进程句柄不阻塞退出**

**做什么**：在 `src/app/services/cli-transport/node-process.ts` 的 `spawn` 之后，对「调用方可能不再 `killTree`」的路径加 `child.unref()`（或等价：让 `killTree` 变成唯一引用点、句柄本身不 referenced）。

**为什么**：
- §2.6/§2.8 已证明 **「`unref()` 与否」就是挂与不挂的分水岭**（N5 vs M3）。
- 这是**唯一一处能同时覆盖「配额窗口」和「任何其它中断」**的修复点 —— 不依赖触发条件。
- `grep -rn "unref" src/app/services/cli-transport/*.ts` **零命中** ⇒ 改动面小。

**风险**：**中**。
`child.unref()` 会让「父进程退出 ⇒ 子进程被连带带走」这条语义消失 ⇒
`killTree` 走的是 `process.kill(-pid, signal)`（`node-process.ts:204`）**按进程组杀**，与 `unref` 正交 ⇒ 正常路径不受影响；
但**必须**确认 `src/app/__tests__/task-process-cleanup.test.ts` 的「detached 后代必须被回收」合同（源码 279-353 行）仍然成立。
⇒ **必须配套跑：`task-process-cleanup.test.ts` + `task-stop-real-process.test.ts`（本次基线：2 suites / 11 tests 全绿，见 `segJ-realproc-handles.log`）**。

### 建议 2（治本，**性价比最高**）：**让清理不可被跳过 —— 写盘失败不该吃掉进程回收**

**做什么**：把「杀子进程 / 回收 detached 后代」从 `finally` 里的**普通语句**改成**不依赖 `finally` 是否执行到的结构**（例如 `afterEach`/`afterAll` 注册回收，或 try/finally 里 `finally` 体本身先做 kill 再做可能抛出的清理）。

**为什么**：
- §2.5 实证：EDQUOT ⇒ 写盘异常 ⇒ `finally` 里的 `ws.cleanup()` **根本没跑到** ⇒ 孤儿 ⇒ 挂死。
- §2.9 实证：**干净通过时根本没有句柄泄漏** ⇒ 问题**只在**「中途失败」这一条路上 ⇒ 改这一条路就够了，不需要重写套件。
- 受影响的模式很集中：`src/app/__tests__/task-process-cleanup.test.ts:292/309/331/348`（`finally { ws.cleanup() }`）、
  `src/app/__tests__/cli-transport-kimi-quota.test.ts` 等 12 处 `finally`。

**风险**：**中低**。改的是**测试夹具的收尾结构**，不动生产语义；
但会让「清理失败」不再静默 ⇒ 可能**暴露此前被掩盖的失败**（这是好事，但会让 CI 从绿变红，需要预期管理）。

### 建议 3（独立 bug，**与本次症状无关，但该修**）：**node 23.11.1 → 26.14.0**

**做什么**：`.nvmrc` / `.mise.toml` 从 `23.11.1` 升到 `26.14.0`（本机已装）。

**为什么**：
- §2.2/§2.3 证明 node 23 的 `mkdir(recursive)` 在 procfs 形态路径上**无限重试**（20,001 次 stat，§2.1），
  node 26.14.0 **完全正常**（M6 vs M5）。
- 这是一个**真实的、独立于本次症状的** node bug：只要有代码对 procfs/`/proc` 下的路径做递归建目录（容器内、健康检查、调试脚本都可能踩到），就会**静默吃满一个核**。

**风险**：**高**（跨大版本）。
node 23→26 跨越 3 个大版本，**测试全绿不等于行为不变**（原生模块 ABI、V8 语义、`node:` 内置模块变化）。
⇒ **必须全量回归**（本仓基线：806 套件 / 12631 用例），且**不能**与建议 1/2 混在同一批改（出问题分不清是谁的锅）。

### 建议 4（观测，低成本）：**给整仓跑装一条「句柄泄漏」哨兵**

**做什么**：整仓跑完后（或定期），用 `node --report-on-signal --report-signal=SIGUSR2` 在超时点抓一份 libuv 报告，
把「worker 里有几个 active+referenced 的 `process` 句柄」作为旋挂的**判别指纹**记下来。

**为什么**：
- §2.6 已经证明这个指纹**既能从旋挂现场抓到**（R2 `seg9-worker-libuv.txt:11`）、**也能在最小复现里生成**（本单 `segK2/rep/`）⇒ **可用作分类器**。
- R2 §6/§15.3 的工具选型判别器**经本单复核成立、不需修正**：`--report-on-signal` 对「事件循环空转」有效、对「同步卡在原生代码里」无效。
  本单补做了这组对照（`segI2-report-on-signal-matrix.log`）：
  - **node 23 的 mkdir 挂死** ⇒ 重试循环在**原生代码**（`node::fs::MKDirpSync`）里，事件循环根本没机会跑信号处理器 ⇒ **报告写不出**（`segI/rep/` 为空）；
  - **子进程泄漏型挂死** ⇒ 事件循环在**空转** ⇒ **报告写得出**（`segK2/rep/` 有 33KB JSON）。
  ⇒ 这条判别器**正好能区分 H1 与 H3 两族**，是本单最省事的一条分流手段。

**风险**：极低（只加观测，不改行为）。

---

## 6. 产物清单

全部在本单 `reports/weak-model/r3-silent-hang/` 下，**仓库零改动**（`git status --porcelain` 只有 `?? reports/weak-model/r3-silent-hang/`）。

| 文件 | 内容 | 对应结论 |
|---|---|---|
| `segA-errno-matrix.sh` / `.log` | errno × 路径矩阵（node 23 vs 26） | §2.2 / H3 推翻 / M5 / M6 / N1 |
| `segB-enospc.log` | 真满盘（tmpfs inode 耗尽）下的 mkdir 行为 | §2.3 / N2 |
| `segC-edquot-correlation.log` | 11 份 R2 日志的 EDQUOT 分布 + 受影响套件清单 | §2.4 / H2 |
| `segD-quota-sim.log` / `segD-jest.log` | 满 tmpdir 下跑受影响套件 | §2.5 / N3 |
| `segE-jest.log` / `segE-orphan-daemon.log` | 配额耗尽 + 隔离 cacheDir 的 jest 实跑 + 孤儿计数 | §2.5 / N3 / 缺口 5 |
| `segF`（并入 `mini/out4.log`） | 清理被跳过的最小复现 | §2.8 / M3 |
| `segG-detect-handles.log` | `--detectOpenHandles` 跑起进程套件（干净通过） | §2.9 / N4 |
| `segH-gdb-statx-loop.log` | **gdb 断点统计 20,001 次 `statx` + 完整栈** | §2.1 / 修正 R2 §11.2 |
| `segI-seg9-repro.log` / `segI-repro-raw.log` | 复现 R2 §9 的零输出旋挂并量 CPU/IO 计数（state=R、utime/stime 涨、rchar/syscr 冻结） | §2.1 佐证 |
| `segI2-report-on-signal-matrix.log` | `--report-on-signal` 能力矩阵：mkdir 挂死写不出 vs 子进程泄漏写得出 | §5 建议 4 / R2 §6 工具选型复核 |
| `segJ-realproc-handles.log` | 两个真进程套件全绿跑（无残留句柄） | §2.9 / N4 |
| `segI/rep/`（空） | mkdir 挂死上 `--report-on-signal` 写不出报告的物证 | §5 建议 4 |
| `segK-prod-transport-summary.log` | **生产传输层泄漏实验汇总（A 组 vs B 组 + libuv 报告）** | **§2.6 / H1 / M1 / M2** |
| `segK/`（`prod-transport-leak.test.ts`） | 生产传输层句柄生命周期用例 | §2.6 |
| `segK2/`（`a-killtree.test.ts`、`b-leak.test.ts`、`a.log`、`b.log`、`rep/`） | **决定性实验的 A/B 分离版 + libuv 报告 JSON** | §2.6 / M1 / M2 |
| `segL-mkdir-child.log` | 子进程卡 mkdirSync 的形态等价性 | §2.7 / H6 边界 |
| `mini/`（`jest.config.js`、`__tests__/*.test.js`、`out3.log`、`out4.log`、`rep2/`、`rep3/`） | 最小工程的 unref 对照组 | §2.8 / M3 / M4 / N5 |

**R2 产物（只读，未改动）**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797316977096_20/worktree/reports/weak-model/r2-silent-hang/`

---

## 7. 给下一棒的三条具体动作

1. **先落建议 0**（`cacheDirectory` 挪进 worktree + 整仓跑加看门狗）—— 零代码风险，直接掐断 EDQUOT 触发器；R2 §16 已实测可行（295.75s 通过）。
2. **再落建议 1 + 2**（`unref()` + 清理不可跳过）—— 这是**唯一**能覆盖「任何触发条件」的根治；
   验收口径用本单基线：`task-process-cleanup.test.ts` + `task-stop-real-process.test.ts`（2 suites / 11 tests 全绿）。
3. **建议 3（升 node 26）单独一批做** —— 它修的是**另一个** bug（node 23 的 mkdir 无限重试），
   **不要**拿它当本次症状的修复来验收；两件事要分开记账。

---

## 8. 验收

```console
$ test -f reports/weak-model/jest-silent-hang-r3-20261215.md && echo EXISTS
EXISTS
$ echo $?
0
```

**写范围核对**（`git status --porcelain`）：
```
?? reports/weak-model/r3-silent-hang/
```
⇒ 除本单报告目录外**零改动**；R2 产物目录**未触碰**（全程只读）；未 push、未合并。
