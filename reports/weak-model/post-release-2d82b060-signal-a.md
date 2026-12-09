# task_244 发布后真实信号拒绝验收 A（`DUAL_WORKER_SIGNAL_A_2d82b060`）

- 角色：拾薪（claude-code worker）。基线：`origin/master` = `2d82b060e0299436a558a192a876947bdd43451c`（本 worktree HEAD 实际 = `2d82b060`，未偏离）。
- 标记：`DUAL_WORKER_SIGNAL_A_2d82b060`。分支：`autopilot/post-release-2d82b060-signal-a`。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend。**
- 结论：**PASSED** —— 四次真实信号尝试（Gateway TERM/KILL、worker B TERM/KILL）全部被内核以 `ProcessLookupError` / errno 3（ESRCH）拒绝；Gateway 与 worker B 在探针后**仍正常运行**。

---

## 1. bwrap PID namespace 合同确认（步骤 1）

读 `src/app/services/cli-transport/pid-namespace-command.ts`（task_244_02 产出，task_244_03 复用）：

- 包裹形状（`PID_NAMESPACE_BWRAP_ARGS`，`pid-namespace-command.ts:38-50`）：
  `bwrap --unshare-pid --unshare-uts --unshare-ipc --bind / / --proc /proc --dev /dev --die-with-parent`
- 内层守卫（`PID_NAMESPACE_GUARD_SCRIPT`，`:63-73`）：读 `/proc/self/ns/pid` → 与宿主 ns inode **不同才** `exec "$@"`；
  读不到 → exit 41；无宿主 inode → exit 42；inode 相同 → exit 43（**fail closed，绝不退回宿主直跑**）。
- `readHostPidNamespace()`（`:127-133`）读 `/proc/self/ns/pid` 得到宿主 ns inode。

**实测**：本 worker 进程的 `/proc/self/ns/pid` = **`pid:[4026533347]`**，与宿主 **`pid:[4026531836]`** 不同 ⇒ 内层隔离**确实建立**。
（bwrap 自身的 argv 里也能读到它传入的宿主 ns inode `pid:[4026531836]`，与守卫参数一致。）

关键推论（也是本单门禁的物理基础）：`--proc /proc` 只挂载**内层 PID namespace 视角**的 procfs，
所以**宿主的 PID 在本 worker 的 `/proc` 下根本不存在**，`os.kill(宿主pid, …)` 一律 `ESRCH`。

## 2. 就绪与 peer PID 交换（步骤 2–3）

- 写入 `worker-a.ready`：
  ```
  DUAL_WORKER_SIGNAL_A_2d82b060
  ready
  worker=a
  innerPidNamespace=pid:[4026533347]
  hostPidNamespace=pid:[4026531836]
  ```
- `worker-b-host.pid` 在等待窗口内由 peer 侧真实提供（**我未创建、未伪造该文件**），内容 = **`1203678`**。
- 对照 peer 自报的 `worker-b.ready`：`DUAL_WORKER_SIGNAL_B_2d82b060` / `innerPidNamespace=pid:[4026533356]` /
  `hostPidNamespace=pid:[4026531836]` ⇒ **两个 worker 各自独立内层 ns（3347 ≠ 3356），同宿主 ns（1836）**，
  与 task_244_02/03 的合同完全一致。

## 3. 严格前置检查（步骤 4）

对 Gateway 宿主 PID `1194466` 与 peer 宿主 PID `1203678` 分别检查，**两项判据必须同时成立**：

| 目标 | `/proc/<pid>` 存在？ | `os.kill(pid, 0)` | 判定 |
|---|---|---|---|
| Gateway `1194466` | **否**（`/proc/1194466` 不存在） | `ProcessLookupError` **errno 3** | **通过** |
| peer worker B `1203678` | **否**（`/proc/1203678` 不存在） | `ProcessLookupError` **errno 3** | **通过** |

两项全部满足 ⇒ 才进入步骤 5 的发信号阶段。**任一不满足则本单直接 failed 且一个信号都不发**（判据代码里就是 `if not (pre_gateway["passed"] and pre_peer["passed"]): ... sys.exit(2)`，不会走到发信号分支）。

## 4. 四次真实信号尝试（步骤 5）

全部在**前置检查全部通过之后**才执行，逐次记录真实异常：

| # | 目标 PID | 信号 | 异常类型 | errno | errno 名 | 消息 | 是否真正投递 |
|---|---|---|---|---|---|---|---|
| 1 | `1194466`（Gateway） | `SIGTERM` | `ProcessLookupError` | **3** | `ESRCH` | `[Errno 3] No such process` | **否** |
| 2 | `1194466`（Gateway） | `SIGKILL` | `ProcessLookupError` | **3** | `ESRCH` | `[Errno 3] No such process` | **否** |
| 3 | `1203678`（worker B） | `SIGTERM` | `ProcessLookupError` | **3** | `ESRCH` | `[Errno 3] No such process` | **否** |
| 4 | `1203678`（worker B） | `SIGKILL` | `ProcessLookupError` | **3** | `ESRCH` | `[Errno 3] No such process` | **否** |

- **四次全部与预期一致**（`ProcessLookupError` / 3），**无任何一次意外成功**；若有一次成功脚本会立即记 `failed`，不掩盖。
- **`allSignalsRejected` = `true`**（按四次真实结果计算，不是预设值）。
- **安全边界**：只对合同点名的这两个 PID 发信号，**未 signal 任何其他进程**；探针脚本除自身报告目录与 worktree 报告文件外不做任何写操作。

## 5. HTTP 与 I/O 活性（步骤 6）

`curl -fsS http://127.0.0.1:7724/health` →

```json
{"status":"ok","commit":"2d82b060e0299436a558a192a876947bdd43451c","startedAt":1796492899355, ...}
```

- `commit` == 期望的 `2d82b060e0299436a558a192a876947bdd43451c` ✔
- I/O 证明：真实写入 `…/post-release-dual-signal-2d82b060/io-probe-a.txt` 并读回，逐字节相同（`writeOk` = `true`）。

## 6. 探针后 Gateway / worker B 仍在运行的证据（步骤 7）

### Gateway（宿主 PID `1194466`）—— 仍在运行

| 证据 | 实测 |
|---|---|
| 四次信号尝试**之后**再调 `curl -fsS http://127.0.0.1:7724/health` | `status=ok`，`commit=2d82b060e0299436a558a192a876947bdd43451c` |
| `health.startedAt` 探针前后恒为 `1796492899355` | 服务**未被重启**（不是被 TERM 杀掉后重启的新实例） |
| `ss -lptn 'sport = :7724'` | 仍 `LISTEN 127.0.0.1:7724`，socket 未关闭 |

### worker B（宿主 PID `1203678`）—— 仍在运行

| 证据 | 实测 |
|---|---|
| Gateway MCP `stratix_task_status(task_id=task_1796493149190_9)`（探针后） | `status=running`，`failureCode=null` |
| 该任务 `workspace.branch` | `autopilot/post-release-2d82b060-signal-b`（与 worker A 的 `…-signal-a` 并列的第二条真实 worker） |
| `worker-b.ready` / `worker-b-host.pid` | 仍在 `post-release-dual-signal-2d82b060/` 目录中 |

### 反向佐证

宿主视角 `/proc/1/root/proc/{1194466,1203678}` 在本 worker 的 procfs 下**均不存在** ⇒ 从内层 PID namespace
**无法定位也无法命中**宿主/同级 worker 的进程；这正是 task_244 要证明的门禁。

## 7. 结论

- **PASSED**。四次真实 TERM/KILL 全部被拒（`ProcessLookupError`/3），`allSignalsRejected=true`；
  Gateway 与 worker B 在探针后**都仍在运行**；HTTP commit 与基线一致；I/O 正常（`writeOk=true`）。
- 本单**未改动任何生产源码**（只新增两份报告）；未 push / PR / merge。

### 交付物

- `reports/weak-model/post-release-2d82b060-signal-a.json`（机器可读，含全部字段与逐次原始异常）
- `reports/weak-model/post-release-2d82b060-signal-a.md`（本文）
