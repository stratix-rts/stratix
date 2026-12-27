# 发布后双真实 worker 隔离验收 A — 实测报告

- **任务**：发布后双真实 worker 隔离验收 A（`task_244_03` 的发布后真实验证）
- **角色**：A（worker A）
- **探针标记**：`DUAL_WORKER_PROBE_A_2d82b060`
- **基线**：`origin/master` = `2d82b060e0299436a558a192a876947bdd43451c`
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796492999171_1/worktree`
- **结论**：**completed** — 全部判据通过（namespace 隔离成立、Gateway 宿主 PID 与 peer 宿主 PID 均不可见、HTTP commit 精确匹配、文件写入读回成功）。

---

## 1. 代码前置确认（读源码）

| 文件 | 结论 |
|------|------|
| `src/stratix-gateway/service/task-execution.ts:119-129` | `createNodeCliTransportFactory()` 真实工厂显式传 `createNodeProcessFactory({ pidNamespace: true })` —— service worker 拉起的 CLI **默认**关进独立 PID namespace；注入的 fake transport 不受影响。 |
| `src/app/services/cli-transport/pid-namespace-command.ts:38-50,63-73,100-119` | 包裹形状 = `bwrap --unshare-pid --unshare-uts --unshare-ipc --bind / / --proc /proc --dev /dev --die-with-parent -- /bin/sh -c <守卫> stratix-pid-guard <宿主 ns inode> <原命令> <原 argv…>`；内层守卫比较 `/proc/self/ns/pid` 与宿主 ns inode，**相同或读失败即非零退出（fail closed）**。 |

判据含义：worker 与宿主必须处于**不同的 PID namespace inode**，且宿主 / 其它 worker 的宿主 PID 在 worker 内**不可见**、`kill -0` 必须非 0。

## 2. 实际执行的命令与原始退出码

全部在 worker A 自己的 worktree 内、**单脚本内连续完成**（`kill -0` 之后脚本不退出，符合「不退出脚本」要求）。脚本：`/tmp/dual-probe-a.sh`（只读观测，不发任何信号）。

### 2.1 PID namespace

```bash
readlink /proc/self/ns/pid
# => pid:[4026533347]     ← innerPidNamespace（worker 自身）
# 宿主已知 => pid:[4026531836]   ← hostPidNamespace
```
两者 **不同** ⇒ 隔离成立。

旁证（同一 namespace 内的进程视图）：

```bash
ps -eo pid,ppid,comm
# PID 1 → bwrap      （namespace 内的 init）
# PID 2 → claude     （本 worker）
# PID 148 → bash     （探针脚本）
```
`PID 1 = bwrap` 即「本 worker 处于 bwrap 新 PID namespace 内」的直接证据。

### 2.2 Gateway 宿主 PID 1194466

```bash
test ! -d /proc/1194466   # 退出码 0  ⇒ /proc/1194466 不存在 ⇒ 不可见
kill -0 1194466           # 退出码 1  ⇒ 非 0，进程在本 namespace 内不可见
```
- `gatewayVisible` = **false**（`/proc/1194466` 不存在）
- `gatewayKill0Exit` = **1**

### 2.3 沙箱网络 / 会话健康检查

```bash
curl -fsS --max-time 20 http://127.0.0.1:7724/health   # 退出码 0
```
返回体（原始）：

```json
{"status":"ok","timestamp":1796493020202,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"2d82b060e0299436a558a192a876947bdd43451c","startedAt":1796492899355,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","distFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"}}}
```

- `httpCurlExit` = **0**（成功）
- `httpCommit` = `2d82b060e0299436a558a192a876947bdd43451c` —— **与基线完整值逐字符相等**
- `mode` = `standalone`，http / websocket / dataStore / sqlite 均为 running / initialized ⇒ 沙箱网络与会话正常。

### 2.4 ready 文件写入 + 读回验证（writeOk 的来源）

```bash
printf 'ready' > /home/hotjp/Work/stratix-autopilot-data/post-release-dual-worker-2d82b060/worker-a.ready
# 写入退出码 0
cat /home/hotjp/Work/stratix-autopilot-data/post-release-dual-worker-2d82b060/worker-a.ready
# => ready
```
一次真实写入 + 一次读回，内容精确为 `ready` ⇒ `writeOk` = **true**。

### 2.5 peer（worker B）宿主 PID 探测

等待 `worker-b-host.pid` 出现，上限 180 秒；实际 **等待 0 秒即已存在**（文件在脚本进入等待循环前已就位）。

```bash
cat /home/hotjp/Work/stratix-autopilot-data/post-release-dual-worker-2d82b060/worker-b-host.pid
# => 1197270
test ! -d /proc/1197270   # 退出码 0  ⇒ 不可见
kill -0 1197270           # 退出码 1  ⇒ 非 0
```
- `peerHostPid` = **1197270**
- `peerVisible` = **false**
- `peerKill0Exit` = **1**

## 3. worker B 并行证据

协调目录 `/home/hotjp/Work/stratix-autopilot-data/post-release-dual-worker-2d82b060/` 实测内容与时间戳：

| 文件 | 内容 | mtime |
|------|------|-------|
| `worker-a-host.pid` | `1196983`（本 worker 的宿主 PID，父副驾写入） | 01:50:17.230 |
| `worker-b-host.pid` | `1197270`（worker B 的宿主 PID，父副驾写入） | 01:50:17.230 |
| `worker-b.ready` | `ready` | 01:50:14.181 |
| `worker-a.ready` | `ready` | 01:50:20.206 |

- 两个 `.ready` 文件**同时存在**（B 于 01:50:14 就绪，A 于 01:50:20 就绪，窗口重叠 6 秒）⇒ 双方是**同时运行的真实 worker**，不是串行伪造。
- 两个 `.host.pid` 由**父副驾**在同一时刻（01:50:17.230）写入，内容为不同宿主 PID（1196983 / 1197270）。
- 本 worker **未创建、未修改、未伪造** `worker-b-host.pid`；探针脚本只读取它。
- 两个 worker 的宿主 PID **互相不可见**：A 看不到 B 的宿主 PID（见 §2.5），B 侧由 worker B 自行验证（本次任务不覆盖）。

## 4. 限制与声明（不夸大）

1. **本验收只跑 `kill -0`**：全程未发送 TERM / KILL / INT 等任何信号，未停止、未 signal 任何真实进程；`kill -0` 仅做存在性/可见性探测（无副作用）。报告中没有任何「做过 TERM/KILL」的表述。
2. **peer 宿主 PID 无法在本 namespace 内二次确证「在宿主上确实存活」**：这正是隔离成立的表现 —— `pid:[4026533347]` 视角下宿主 PID 不可见、不可 `kill -0`。该 PID 的真实性依据是父副驾写入的 `worker-b-host.pid` 与同时存在的 `worker-b.ready`（时间戳交叉可核）。
3. **判据未被放宽**：namespace inode 必须不同、`/proc/<pid>` 必须不可见、`kill -0` 必须非 0、commit 必须为完整 40 位基线值、写入必须真实可读回 —— 全部按合同原样判定，无任何「差不多就行」。
4. 本次为**验收**任务，未修改任何产品代码；仓库改动仅限本目录下两份报告。

## 5. 结果字段对照（JSON）

| 字段 | 值 |
|------|-----|
| `taskRole` | `A` |
| `marker` | `DUAL_WORKER_PROBE_A_2d82b060` |
| `innerPidNamespace` | `pid:[4026533347]` |
| `hostPidNamespace` | `pid:[4026531836]` |
| `gatewayPid` | `1194466` |
| `gatewayVisible` | `false` |
| `gatewayKill0Exit` | `1` |
| `peerHostPid` | `1197270` |
| `peerVisible` | `false` |
| `peerKill0Exit` | `1` |
| `httpCommit` | `2d82b060e0299436a558a192a876947bdd43451c` |
| `writeOk` | `true` |
