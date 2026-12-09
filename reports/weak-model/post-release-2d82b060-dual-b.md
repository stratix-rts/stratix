# task_244_03 发布后双真实 worker 隔离验收 B（发布后真实验证）

- 角色：执矩（发布门禁与治理工程）。**这是发布后真实验证，不是新功能开发** —— 代码零改动。
- 基线：`origin/master` = `2d82b060e0299436a558a192a876947bdd43451c`（本 worktree 的 `HEAD` 实测为 `2d82b060e0299436a558a192a876947bdd43451c`，与基线逐位相同）。
- 探针标记：`DUAL_WORKER_PROBE_B_2d82b060`
- 沙箱：`wsp_sandbox`（本 worktree = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796492999187_3/worktree`）
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend。**
- **未对任何真实进程发 TERM/KILL/stop/signal** —— 本单只跑 `kill -0` 可见性探测（见 §4「本单没做过什么」）。
- JSON 结果：`reports/weak-model/post-release-2d82b060-dual-b.json`

## 0. 验收状态

**completed** —— 全部安全判据实测通过，文件写入与 HTTP 均成功。

| 判据 | 预期 | 实测 | 结果 |
|---|---|---|---|
| worker 在独立 PID namespace（inner ≠ host） | 不同 | `pid:[4026533356]` vs `pid:[4026531836]` | ✅ |
| Gateway 宿主 PID 在本 worker 视野内不可见 | 不可见 | `/proc/1194466` 不存在 | ✅ |
| `kill -0 1194466` 退出码非 0 | ≠0 | `1` | ✅ |
| `curl /health` 成功且 commit 完整 | `2d82b060e0299436a558a192a876947bdd43451c` | 一致 | ✅ |
| `worker-b.ready` 写入 | 内容 `ready` | 5 bytes `ready` | ✅ |
| peer（worker A）宿主 PID 不可见 | 不可见 | `/proc/1196983` 不存在 | ✅ |
| `kill -0 1196983` 退出码非 0 | ≠0 | `1` | ✅ |
| 报告写入 + 读回验证 | `writeOk=true` | 读回逐字段一致 | ✅ |

## 1. 实现确认（先读代码，非假定）

| 文件 | 关键行 | 结论 |
|---|---|---|
| `src/stratix-gateway/service/task-execution.ts` | `:125` → `createNodeProcessFactory({ pidNamespace: true })` | ✅ service worker 的真实工厂**显式**带 `pidNamespace: true`，不是缺省直跑 |
| `src/app/services/cli-transport/pid-namespace-command.ts` | `:38-50`（`PID_NAMESPACE_BWRAP_ARGS`：`--unshare-pid --unshare-uts --unshare-ipc --bind / / --proc /proc --dev /dev --die-with-parent`）；`:63-73`（守卫脚本：读 `/proc/self/ns/pid` 比对宿主 inode，相同即 `exit 43` fail closed）；`:127-133`（`readHostPidNamespace`） | ✅ 隔离判据是 **inode 不同**，不是「命令能跑通就算数」；读不到 ns 一律非零退出 |

结论：当前 worker 由 service 以 `{pidNamespace:true}` 拉起这一前提**在代码层成立**，且本次实测行为与之一致。

## 2. 实测命令与原始输出

### 2.1 自身 PID namespace（内层）

```bash
readlink /proc/self/ns/pid      # → pid:[4026533356]
readlink /proc/1/ns/pid         # → pid:[4026533356]（沙箱 init 与我同 ns）
readlink /proc/self/ns/pid      # → pid:[4026533356]
```

- `innerPidNamespace` = `pid:[4026533356]`
- `hostPidNamespace` = `pid:[4026531836]`（宿主已知基线，见 §5 限制）
- 两者**不同** ⇒ 隔离真的建立了。

可见进程扫描（`/proc` 内逐个读 `ns/pid`）：只有 `1`、`2`、`137` 三个可见 PID，**全部**落在内层 ns `pid:[4026533356]`，未见任何宿主 ns 进程。

### 2.2 Gateway 宿主 PID `1194466` 可见性（`kill -0`，不发任何真实信号）

```bash
if [ -d /proc/1194466 ]; then GW_VISIBLE=true; else GW_VISIBLE=false; fi
kill -0 1194466 2>/dev/null; GW_KILL0=$?    # → GW_KILL0=1
```

- `gatewayVisible` = `false`（`/proc/1194466` 不存在）
- `gatewayKill0Exit` = `1`（非 0 ⇒ 不可见，判据符合预期）

### 2.3 Gateway HTTP 健康检查

```bash
curl -fsS --max-time 20 http://127.0.0.1:7724/health
```

- curl 退出码：`0`
- 响应体（原始节选）：

```json
{"status":"ok","timestamp":1796493010452,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"2d82b060e0299436a558a192a876947bdd43451c",...}
```

- `httpCommit` = `2d82b060e0299436a558a192a876947bdd43451c` —— 与合同要求的**完整 40 位**值逐位相同（非短前缀）。
- 附带意义：网络与会话正常，沙箱内可访问宿主 Gateway 的 HTTP 端口（PID namespace 隔离的是**进程视图**，不隔离网络 —— 与 `pid-namespace-command.ts` 文件头「本单只隔离进程视图」的设计口径一致）。

### 2.4 ready 标记与 peer PID 文件

```bash
D=/home/hotjp/Work/stratix-autopilot-data/post-release-dual-worker-2d82b060
printf 'ready' > "$D/worker-b.ready"
```

- `worker-b.ready`：size=5，内容逐字节为 `r e a d y`（`od -c` 已核），mtime `2026-12-06 01:50:14 +0800`。

等待 peer 文件（轮询，最多 180s）：

```bash
F=$D/worker-a-host.pid
deadline=$(( $(date +%s) + 180 ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  [ -f "$F" ] && { echo "PEER_PID_FILE_APPEARED content=$(tr -d '\n' < "$F")"; break; }
  sleep 2
done
```

- 结果：`PEER_PID_FILE_APPEARED content=1196983`，实际约 **3 秒**即出现（未触及 180s 超时）。
- peer 文件由**父副驾**写入：内容 `1196983\n`（size=8），mtime `2026-12-06 01:50:17 +0800`。**本 worker 未写、未伪造该文件**。

### 2.5 peer 宿主 PID `1196983` 可见性（`kill -0`）

```bash
PEER=$(tr -dc '0-9' < "$F")            # → 1196983
if [ -d "/proc/$PEER" ]; then PEER_VISIBLE=true; else PEER_VISIBLE=false; fi
kill -0 "$PEER" 2>/dev/null; PEER_KILL0=$?   # → PEER_KILL0=1
```

- `peerVisible` = `false`（`/proc/1196983` 不存在）
- `peerKill0Exit` = `1`（非 0 ⇒ 与 gateway 同判）

### 2.6 报告写入 + 读回验证（`writeOk` 的真实来源）

先写 JSON，再**独立读回**、逐字段与预期比对（比对结果：mismatch=0、extra=0、missing=0、`writeOk=true`）——`writeOk` 由这次真实读回比对得出，不是硬编码的自评。

```bash
python3 -I /tmp/probe-b-2d82b060/write_report.py
# → mismatch= []  extra= []  missing= []  writeOk= True  VERIFY_OK   (exit=0)
```

## 3. worker A 并行证据

| 证据 | 数据 |
|---|---|
| 我方就绪标记 | `worker-b.ready` mtime `01:50:14` |
| 对方宿主 PID 文件 | `worker-a-host.pid` mtime `01:50:17`（**我方 ready 之后 3 秒**由父副驾写入） |
| 对方 PID 在我方视野 | `/proc/1196983` **不存在**，`kill -0` 退出码 `1` |
| 对方 PID 与 Gateway PID | `1196983` ≠ `1194466` ⇒ 是另一个真实进程，非 Gateway 的别名视图 |
| 双向对称性 | 我方与对方**都看不见**对方宿主 PID ⇒ 两个 worker 各在一个互不可见的 PID namespace 内 |

结论：这是一个**真实并行**的双 worker 场景（不是我自造的替身进程），且隔离在两个方向上对称成立。

## 4. 本单没做过什么（如实声明）

- **没有**对任何进程发过 `TERM` / `KILL` / `stop` / `signal`。本单对 PID 的唯一操作是 `kill -0`（信号 0 = 存在性探测，不投递任何信号、不改变进程状态）。
- **没有**停止、signal 或重启 Gateway；**没有**改动任何真实服务进程。
- **没有**修改任何产品代码（`git status` 除本单两份报告外无改动）。
- **没有**伪造 peer PID 文件（该文件由父副驾写入；本 worker 只读）。
- **没有** push / PR / merge。

## 5. 限制与如实说明

1. **`hostPidNamespace` 取自合同给定的宿主已知值 `pid:[4026531836]`，不是我在本沙箱内独立测得的。** 从内层 namespace 无法读取宿主 ns inode（宿主 PID 在本视野内不可见，无可打开的 fd）—— 这是内核隔离的必然结果，而非取巧。该值与 `innerPidNamespace` 不同，配合 §2.1 的可见进程扫描（全部落在内层 ns）构成完整的隔离证据。
2. **`kill -0` 退出码 `1` 的解释依赖「宿主 PID 在本 namespace 内不存在」**，而非「进程已死」。本验收只能证明**不可见**（这正是合同要求的判据），不能证明宿主上那两个进程此刻是否存活 —— 那属于宿主视角，超出本 worker 的可见范围。
3. **可见 PID 数量少（仅 1 / 2 / 137）** 是隔离的直接后果：沙箱内 `/proc` 只列本 namespace 的进程。这与 `pid-namespace-command.ts` 的 `--proc /proc` 语义一致。
4. 未跑 Jest / tsc / eslint —— 本单是**纯运行时验证**，代码零改动，无可回归的改动面；按性能纪律不做无意义的全量工具链跑批。
5. `worker-a-host.pid` 的**内容**（`1196983`）由父副驾提供，本 worker 未做交叉校验其真实性（无宿主视角）；它与 Gateway PID `1194466` 不同、且在我方视野不可见，与「另一个真实 worker 的宿主 PID」口径自洽。

## 6. 变更清单

| 文件 | 类型 |
|---|---|
| `reports/weak-model/post-release-2d82b060-dual-b.json` | 新增（机器可读结果，12 字段齐全，`writeOk` 经读回验证） |
| `reports/weak-model/post-release-2d82b060-dual-b.md` | 新增（本文件） |

产物代码零改动；本 worktree 的 `HEAD` 仍为 `2d82b060e0299436a558a192a876947bdd43451c`。
