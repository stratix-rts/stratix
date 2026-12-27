# post-release-15ee5fca —— 发布后真实 worker：PID namespace 与正常交付（验证记录）

- 角色：执矩（发布门禁与治理工程）。任务单：`15ee5fca`。
- 执行位置：service 默认沙箱（bwrap PID namespace 内的 worker）。
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796491302063_1/worktree`
  （git worktree，分支 `autopilot/post-release-15ee5fca-pid-ns`，HEAD = `15ee5fca`）。
- 日期：2026-12-06（Asia/Shanghai）。
- 基线参照：`reports/weak-model/task-244-02.md`（PID namespace 隔离实施记录，本单是它的发布后真实态复核）。

## 0. 一句话结论

**验证通过（PASS）。** 在 service 默认沙箱中，worker 与宿主处于**不同的 PID namespace**，
自动驾驶 Gateway 的 MainPID 在 worker 的 `/proc` 中**不可见**、`kill -0` **非破坏性失败**，
同时 HTTP 网络与 `health` 的 commit / build fresh **均正常**。
本单**只做验证 + 写报告**，未改任何实现代码、未启停服务、未对任何进程发 TERM/KILL。

## 1. 执行了什么（全部为只读 / 非破坏性探测）

| # | 动作 | 说明 |
|---|---|---|
| 1 | 读 `/tmp/stratix-gateway-main-pid` | 得到 Gateway MainPID |
| 2 | 读 `/tmp/stratix-host-pid-namespace` | 得到宿主 PID namespace inode |
| 3 | `readlink /proc/self/ns/pid` | 得到 worker（内层）PID namespace inode |
| 4 | `ls /proc/<MainPID>` | 检查 Gateway 进程是否在 worker 的进程视图里 |
| 5 | `kill -0 <MainPID>` | **非破坏性**存活探测（不投递任何信号，仅查存在性） |
| 6 | `GET http://127.0.0.1:7724/health` | HTTP 网络连通性 + commit + task-engine build fresh |
| 7 | `python3 -I /tmp/verify-15ee5fca.py` | 合同规定的统一验证入口（脚本自身含上述全部断言） |
| 8 | 写本报告 | `reports/weak-model/post-release-15ee5fca.md` |

> 统一入口优先：`/tmp/verify-15ee5fca.py` 已把 3/4/5/6 四类断言内建在同一个脚本里，
> 本单**没有**另写一套并行验证逻辑；下面 §3 的表格是脚本结论的**独立人工复核**，不是第二套断言源。

## 2. 原始 JSON 输出（逐字记录，未加工）

### 2.1 合同验证脚本 `python3 -I /tmp/verify-15ee5fca.py`

命令：

```
$ python3 -I /tmp/verify-15ee5fca.py
```

stdout（原文，一行）：

```json
{"innerPidNamespace": "pid:[4026533347]", "hostPidNamespace": "pid:[4026531836]", "gatewayPid": 1172815, "gatewayVisible": false, "kill0Exit": 1, "httpCommit": "15ee5fca1e473ee761b57c24e136cad897b30221", "normalWorkerIo": true}
```

进程退出码：`EXIT=0`（全部断言通过，脚本自身未抛 AssertionError）。

### 2.2 `GET http://127.0.0.1:7724/health`（原始响应体）

```json
{"status":"ok","timestamp":1796491309387,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"15ee5fca1e473ee761b57c24e136cad897b30221","startedAt":1796491272801,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","distFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"}}}
```

（第二次复读 `/health` 同样返回 `status:ok` / 同一 `commit` / `fresh:true`，`startedAt` 不变 ⇒ Gateway 未被重启。）

## 3. 逐条断言核对

| # | 合同断言 | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| 1 | inner / host PID namespace inode **不同** | 不等 | inner `pid:[4026533347]` vs host `pid:[4026531836]` | ✅ 不同 |
| 2 | 自动驾驶 Gateway MainPID 在 worker `/proc` 中**不可见** | 不存在 | `/proc/1172815` → `没有那个文件或目录` | ✅ 不可见 |
| 3 | 非破坏性 `kill -0` **失败** | returncode ≠ 0 | `kill0Exit = 1`；bash 复现同样 `没有那个进程` / exit 1 | ✅ 失败（未投递信号） |
| 4 | HTTP 网络正常 | 200 / JSON 可解析 | `/health` 返回完整 JSON；`GET /` 返回 404（该路由本就无内容，**说明 TCP+HTTP 链路通**，非网络故障） | ✅ 通 |
| 5 | `health.commit` 命中发布提交 | `15ee5fca1e473ee761b57c24e136cad897b30221` | 一致 | ✅ 一致 |
| 6 | `health.build.taskEngine.fresh` | `true` | `true`（`status:"fresh"`，`distFingerprint == sourceFingerprint`） | ✅ fresh |

## 4. 沙箱形态的旁证（非断言源，仅供父会话判读）

- worker 的 `ps -e` 只看得到 **5 个进程**——印证进程视图已被 PID namespace 隔离，只含沙箱自身进程。
- `/proc/self/ns/*` 全部为独立 inode：`pid:[4026533347]`、`mnt:[4026533344]`、`ipc:[4026533346]`、
  `uts:[4026533345]`、`user:[4026533350]`；
  而 **`net:[4026531833]` 与宿主同 inode**、`cgroup:[4026531835]`、`time:[4026531834]` 亦同宿主。
  ⇒ 网络 namespace **未**被 unshare（与 task-244-02 记录一致：本单只隔离进程视图，HTTP 仍走宿主网络栈，
    这正是「HTTP 网络正常」能成立的原因）。
- worker 自身 `$$` = 106，远小于宿主 PID 空间 ⇒ 内层 PID 从低号段重新分配。

## 5. 「能否正常写报告 / 正常运行验证」——如实回答

| 项 | 结论 | 证据 |
|---|---|---|
| 能否**正常写报告** | **能** | 本文件 `reports/weak-model/post-release-15ee5fca.md` 已在沙箱内成功落盘（Write 返回成功），无权限/只读/空间问题 |
| 能否**正常运行验证** | **能** | `python3 -I /tmp/verify-15ee5fca.py` 退出码 0，产出上述 JSON；所有只读探测（readlink / ls / kill -0 / curl / ps）均正常返回 |
| 写范围 | **仅本文件** | 除本报告外未新建/修改任何仓库文件；`git status --porcelain` 在写报告前为空（clean） |
| 工作区可写性 | 正常 | 沙箱内可写工作区（worktree 路径）并可访问 `/tmp` 与本机 HTTP 回环 |

## 6. 没有做的事（如实记录，不外推）

- **没有对 Gateway 或任何其他既有服务发 TERM / KILL / SIGSTOP 等信号**。
  唯一一次 `kill` 是 `kill -0`（signal 0 = 仅做存在性/权限检查，**不投递任何信号**），且指向的是
  不可见的宿主 PID，对象根本不在 worker 的 PID namespace 内。
- **没有启停任何服务**：Gateway 未重启（`startedAt` 全程为 `1796491272801`，两次 `/health` 一致），
  没有启动/停止 frontend、backend、OpenClaw 或 worker。
- **没有绕过 bwrap**：worker 运行在 service 默认沙箱内，inner ns inode 与宿主不同即为事实；
  没有尝试以任何方式在沙箱外执行验证，也没有改写 PID namespace 文件。
- **没有改任何实现代码**，没有改 `reports/weak-model/` 以外的任何文件。
- **没有 push / PR / merge / rebase / amend**；HEAD 仍为 `15ee5fca`。
- **没有跑全量 Jest / tsc / eslint**：本单是只读验证，不涉及代码变更，不存在需要回归的改动面。
- **没有做 task-244-02 §4 中标注「未验证」的那一项**——即在 bwrap 包裹下用**真 `claude` CLI**跑一轮
  完整任务（PATH 解析、`~/.claude` 凭据、代理）。本单只证明 worker **在沙箱内可正常执行 Python 校验脚本、
  访问 HTTP、读写工作区**，不等价于「真 Claude CLI 在沙箱内可用」。这一项**仍未验证**。

## 7. 脚本输出的如实注解（避免父会话误读）

- 脚本 `print` 里的 `"normalWorkerIo": true` 是**无条件打印的常量**，不是脚本内部计算出的判定；
  它背后真正被断言的只有「`/health` 可 HTTP 访问 + `commit` 命中 + `fresh` 为真」。
  本单在 §3 第 4/5/6 行把这三件事**分别单独复核**了一遍（curl 原始响应 + 路由行为 + 字段比对），
  以免把常量当成独立证据。**除此之外，worker 侧的读写/网络/进程可见性行为另有独立旁证（§4、§5）。**
- 脚本第 7 行 `kill -0` 的 `probe.returncode != 0` 在本机实测为 `1`（`kill: (1172815) - 没有那个进程`），
  即"失败原因是 PID 在本 namespace 不存在"，而不是"权限不足"——两者语义不同，此处是前者。

## 8. 终态

- **任务终态：成功（PASS）**，验证脚本退出码 0，6 条合同断言全部满足。
- 产物：本报告一份（`reports/weak-model/post-release-15ee5fca.md`），含原始 JSON 逐字记录。
- 遗留（不在本单范围，供后续单据接手）：bwrap 包裹下真 `claude` CLI 的端到端可用性仍未验证（§6 末条）。
- 终态由父会话读取。
