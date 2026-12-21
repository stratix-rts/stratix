# Worker 内存预算感知调度设计稿

状态：设计稿；实现归后续关停/调度修单。  
主战场：16 GiB 用户机；worker 并发（单个 Claude Code 空闲 300+ MiB）比 gateway 本体更容易触发整体内存压力。

## 1. 目标与边界

- 调度泵每拍在既有能力、池、费用与车道门之外，再按**全机内存余量**限制新唤醒。
- 所有项目与池共享同一份机器预算，禁止每个池各自按 16 GiB 计算而叠加超派。
- 内存不足只延后新唤醒，不伪造任务失败或完成，不改任务相位；排队任务在余量恢复后继续参与匹配。
- 空闲收割只收无在办工作、无有效认领租约、无未消费唤醒票、无未结算工具调用的常驻 worker 进程树。活跃任务的中止仍走既有受控停止与留证链。
- 第一版以 Linux 生产拓扑为准；读不到可靠指标时进入保守档，不猜“内存充足”。

## 2. 新术语

- **Worker 内存预算**：调度泵为本机全部 worker 进程树保留的内存上限，与既有池费用预算相互独立。
- **内存档**：`ample`（充足）/ `constrained`（收紧）/ `paused`（暂停新唤醒）三档，由机器余量与滞后计数共同裁决。
- **空闲收割**：满足 §6 全部空闲条件后，对常驻 worker 进程树执行有审计的受控退出；不是任务取消。

## 3. 接入现有调度泵

复用 `src/app/services/dispatch-pump-service.ts` 的节拍，不另起调度循环：

```text
取 leader 租约
  → 读 WorldState / 策略 / 能力登记表 / 熔断快照
  → 读一次 MemorySnapshot（新端口）
  → resolveMemoryAdmission（新纯函数）
  → 既有 decide + 内存有效容量取最小值
  → 签唤醒票
  → wake
```

内存门必须在**签票前**。否则内存暂停期间签出的票会继续占车道直到过期，恢复后还可能叫醒一批已经超出新预算的 worker。

纯函数与 IO 分离：

```ts
interface MemorySnapshot {
  readonly at: number;
  readonly totalMiB: number | null;
  readonly availableMiB: number | null;
  readonly cgroupLimitMiB: number | null;
  readonly cgroupUsedMiB: number | null;
  readonly workersPssMiB: number;
  readonly source: 'procfs+cgroup' | 'procfs' | 'unavailable';
}

interface MemoryAdmission {
  readonly tier: 'ample' | 'constrained' | 'paused';
  readonly globalLimit: number;
  readonly newWakeAllowance: number;
  readonly reason: 'memory_paused' | 'memory_constrained' | null;
}
```

- `MemorySnapshot` 由 service 端口采集；core 纯函数不读 `/proc`、不读时钟。
- 全局有效并发 = `min(既有各池容量合计, memory.globalLimit)`；每池最终容量再与 `policy.pools[pool].concurrency` 取最小值，内存预算不会放大原池容量。
- `memory_paused` 与 `memory_constrained` 是瞬态门，计入 `decision.blocked`，不得计入 `unmatched`；与 `pool_full` 同属“有人能领，此刻没容量”。
- 池唤醒补位也必须过同一道门，防止绕过正常 decide 的内存限制。

## 4. 采集与预算算法

### 4.1 机器余量

Linux 每拍只读一次：

- `/proc/meminfo`：`MemTotal`、`MemAvailable`；不用 `MemFree`，缓存可回收部分应计入可用。
- 当前服务 cgroup：`memory.max`、`memory.current`；有有限上限时计算 `cgroupHeadroom = max - current`。
- 有效余量 = `min(MemAvailable, cgroupHeadroom)`（cgroup 无上限时只用 MemAvailable）。
- worker 进程树按根 PID + 后代枚举，读取 `smaps_rollup` 的 PSS；容量账优先 PSS，避免把共享 Node/依赖页按 RSS 重复计费。保留 RSS 作观测，不混用两种口径。

采集失败、快照超过两个节拍或进程归属不明时，`source` 降级；连续三次有效快照缺失进入 `paused`，只保留已配置且明确允许的探活名额。

### 4.2 每类 worker 的入场估价

能力登记表按 `agentKind`（必要时再按池）保存有界内存画像：

```json
{
  "kind": "claude-code",
  "initialEstimateMiB": 512,
  "observedPssP95MiB": null,
  "sampleCount": 0,
  "updatedAt": null
}
```

- 512 MiB 只是首版保守入场估价，不宣称每个进程恒为此值。
- 有至少 5 个已结束或稳定样本后，入场估价取 `max(configuredFloor, PSS P95)`；只保留最近 20 个样本及聚合计数，避免画像自身无界增长。
- 进程树存在多个子进程时按整树 PSS 合计；不得只算 CLI 父壳。
- 入场条件：`estimatedWorkerMiB <= effectiveHeadroom - admissionReserveMiB`。高优先级只影响排队顺序，不许绕过硬余量。

建议 16 GiB 首版默认值（均需实机校准）：

| 配置 | 缺省 | 用途 |
|---|---:|---|
| `systemReserveMiB` | 4096 | OS、桌面、浏览器与 gateway 的保底，不划给新 worker |
| `admissionReserveMiB` | 512 | 新 worker 启动峰值与采样误差 |
| `ampleHeadroomMiB` | 6144 | 达到此值才允许完整池并发 |
| `constrainedHeadroomMiB` | 3072 | 低于此值暂停新唤醒 |
| `constrainedGlobalLimit` | 2 | 收紧档的全机 worker 上限，仍受各池原上限约束 |

预算上限：

```text
workerBudget = min(configuredWorkerBudget,
                   MemTotal - systemReserve,
                   cgroupLimit - nonWorkerCgroupUsage)
globalLimit  = min(policyCap,
                   floor(max(0, workerBudget - workersPss) / nextWorkerEstimate)
                   + currentWorkerCount)
newWakeAllowance = max(0, globalLimit - currentWorkerCount - liveWakeTickets)
```

实际实现可简化为逐个计划预扣：每批准一个计划，就从本拍余量减去该类估价；备选 worker 不重复预扣，同一首选/备选计划只预扣一次。

### 4.3 档位与滞后

- `ample`：有效余量 ≥6144 MiB，按原池容量与逐计划预扣放行。
- `constrained`：余量 3072–6144 MiB，全机最多 2 个 worker；每拍最多新唤醒 1 个，禁止低优先级非探活批量起步。
- `paused`：余量 <3072 MiB 或指标持续不可用，`newWakeAllowance=0`。
- 降档立即生效；升档需连续 3 拍满足更高档阈值，且每次升档后 30 秒冷却，避免在阈值附近反复起停。
- 已运行的活跃 worker 不因降档被立即杀死；先停止新唤醒，再做空闲收割。

## 5. 读口与审计

扩展既有 `dispatchPump.snapshot()`，不新建真相源：

```json
{
  "memory": {
    "tier": "constrained",
    "source": "procfs+cgroup",
    "availableMiB": 5210,
    "cgroupHeadroomMiB": null,
    "workersPssMiB": 1080,
    "globalLimit": 2,
    "newWakeAllowance": 1,
    "stableTicks": 3,
    "blocked": { "memory_paused": 0, "memory_constrained": 4 }
  }
}
```

- 每次档位变化写一条有界审计：前后档、有效余量、worker PSS、入场估价、允许/拒绝数。
- 被内存门挡下的任务保留在队列；读口明确显示瞬态容量原因，不进入“无人可领”持久告警。
- 不记录命令行、环境变量、prompt、票 secret；进程清单只留 taskId/workerId/PID 与内存数。

## 6. 空闲收割

常驻 worker 登记 `lastActivityAt`、`activeTaskId`、`claimEpoch`、进程树根 PID 与退出状态。只有同时满足以下条件才进入候选：

1. 没有 running / awaiting_approval / approved 的在办任务，也没有本拍在飞工具调用；
2. 没有有效认领租约、未消费唤醒票或未结算 steer；
3. 最近心跳与输出活动均静默超过 `idleGraceMs`（首版建议 5 分钟）；
4. 进程确由本服务登记并能核对 taskId/workerId/claimEpoch，绝不按进程名扫杀；
5. 本拍内存档为 `constrained`/`paused`，或该 worker 超过更长常规空闲 TTL（首版建议 30 分钟）。

收割顺序：标记 `reaping` 防止新任务绑定 → 再核一次空闲条件 → SIGTERM 整个受管进程树 → 10 秒宽限 → SIGKILL 兜底 → 确认 PID/后代消失 → 写审计并清登记。若复核发现新活动，立即取消收割且不发送信号。

若系统已濒近 OOM 且没有空闲 worker，需要中止活跃任务时，走既有 `stopTask`、WIP 留证与结果信封；选择规则、权限和审计归另一修单。本设计不授权“按内存大小杀最大进程”。

## 7. 配置与灰度

建议在既有 dispatch policy 增加可选 `memory` 段；缺省先为 `observe`：

```json
{
  "memory": {
    "mode": "observe",
    "systemReserveMiB": 4096,
    "admissionReserveMiB": 512,
    "ampleHeadroomMiB": 6144,
    "constrainedHeadroomMiB": 3072,
    "constrainedGlobalLimit": 2,
    "idleGraceMs": 300000,
    "idleTtlMs": 1800000
  }
}
```

灰度顺序：

1. `observe`：只采集与记录“本会挡谁”，不改变唤醒。
2. `admit`：启用新唤醒内存门，不收割。
3. `reap`：单独开启空闲收割；活跃任务中止不在此开关内。

模式或数值非法时按 `observe` 并告警，避免因配置写歪突然停派或杀进程。

## 8. 验证与验收

纯函数测试：

- 三档边界、升档三拍滞后、降档立即、30 秒冷却；cgroup 有界/无界；指标陈旧与读取失败。
- 内存容量与池容量取最小；本拍逐个预扣；活票占名额；备选不重复预扣；池唤醒不能绕过。
- `memory_paused/constrained` 不进入 unmatched；余量恢复后同一任务可正常签票。

服务测试：

- 注入 MemorySnapshot 与进程工厂，不制造真实 OOM；签票前拒绝，拒绝时票台零新增。
- PSS 进程树汇总、共享页口径、子进程退出后的有界样本更新。
- 空闲五条件逐条反例；TERM 后新活动取消收割；TERM→KILL 兜底；重复收割幂等；无跨 task/worker 误杀。

16 GiB 实机验收：

- 逐步提交 1/2/4/8 个同类 worker，记录每拍 MemAvailable、cgroup、整树 RSS/PSS、任务延迟与 OOM 事件。
- 在浏览器等外部负载突增时一个节拍内停止新唤醒，队列不丢、不伪造终态。
- 外部负载消失后按三拍滞后恢复，无唤醒风暴；空闲进程收割后无残留。
- 验收门槛：零系统 OOM、零活跃任务误收割、零无票新唤醒、内存门拒绝时零新增票。
