# 情况说明：Worker 门禁 Node 进程 V8 OOM（2026-12-23）

- 撰写：寻迹（OpenClaw 主会话）
- 场景：本机 NUC12SNKi72 / Omarchy（Linux 7.2.15-4-omarchy），Stratix autopilot worker 正常派活期间
- 性质：情况说明 + 修复建议稿。**仅供负责开发的 Agent 评估决策，方案取舍以开发侧判断为准。**
- 结论速览：近 7 天约 55 次 `node` coredump 全部为 **V8 堆内存耗尽**（`FatalProcessOutOfMemory → abort`），崩的全是 worker 任务门禁命令（`tsc` / `eslint` / `jest-worker`），发生在 task worktree 内。根因是 **worker cgroup 内存上限（3 GiB）与 Node 默认 V8 堆上限（≈4.3 GiB，按整机内存推导）不匹配**。不是调度逻辑错误，内核 OOM 记录全部是 cgroup-limit 自测探针。

## 1. 现象

- Omarchy 桌面通知连续弹出「进程已崩溃：node」（约 53 次，另 2 次 chromium，跨度 12-21 至 12-23）。
- `coredumpctl list --since='7 days ago'`：全部 `node`（mise node 23.11.1 / 26.14.0）SIGABRT，少数 SIGTRAP；`/usr/lib/chromium/chromium` 2 次（SIGABRT/SIGTRAP 各一）。
- 呈"成对"模式：大 dump（tsc，137–160 MB）崩后数秒内跟一个小 dump（jest-worker，5–14 MB）——同一任务门禁链在 cgroup 内存压力下连带失败。
- 同一时段同任务重复撞墙（如 12-22 07:22/07:23、08:10/08:15），说明门禁 OOM 失败后被原样重试。

## 2. 证据

### 2.1 coredump 抽样（代表性 6 例）

| coredump PID | 时间 | 命令行 | 栈特征 |
| --- | --- | --- | --- |
| 81450 | 12-22 07:22 | `task_1797894913622_12/worktree/.../tsc -p tsconfig.app.json --noEmit` | `node::OOMErrorHandler` ← `v8::Heap::FatalProcessOutOfMemory` |
| 2348565 | 12-23 05:26 | `task_1797974053482_23/worktree/.../eslint --cache --max-warnings 200 src` | 同上（含 IneffectiveMarkCompact） |
| 1854774 | 12-23 00:02 | `task_1797954746427_37/worktree/.../tsc --noEmit`（node 26.14.0） | 同上 |
| 569054 | 12-22 13:04 | `stratix-autopilot/node_modules/jest-runner/.../processChild.js` | abort |
| 2616712 | 12-23 06:58 | 同上 jest-worker（node 26.14.0） | `V8_Fatal` ← `CollectionBarrier::AwaitCollectionBackground`（GC 障栅挂死，同类堆问题） |
| 2549094 | 12-22 16:56 | OpenClaw 无头 chromium（`--user-data-dir=.openclaw/browser/...`） | 与 Stratix 无关，单独观察 |

完整清单可用 `coredumpctl list --since='7 days ago'` 复现。

### 2.2 限额与堆配置

- `src/app/services/cli-transport/cgroup-limit.ts:104-107`：`DEFAULT_WORKER_MEMORY_MAX_BYTES = 3 GiB`、`DEFAULT_WORKER_MEMORY_HIGH_BYTES = 2 GiB`；注释假设"worker 尖峰 ≈1.6 GiB 的 1.9 倍 ⇒ 正常 worker 不受影响"。
- 本机 Node 默认 V8 堆上限实测 ≈ **4288 MB**（`node -e 'v8.getHeapStatistics().heap_size_limit'`，按整机内存推导，与 cgroup 无关）。
- worker 侧未注入任何 `--max-old-space-size`（全仓 grep 无命中）。

### 2.3 内核 OOM 排除

近 7 天全部内核 `Memory cgroup out of memory` 记录的 `oom_memcg` 均为 `stratix-worker-probe-oom-*`（含 12-23 11:23 那条 `oom_score_adj=200` 的记录），即 cgroup-limit 的**故意自测探针**（验证 memory.max/oom.group 生效），属预期行为，不是故障，也不产生 coredump（SIGKILL）。桌面通知的来源是上面的 node SIGABRT coredump。

## 3. 根因链

1. worker 被关进独立 cgroup（`memory.max=3G / memory.high=2G`，防护设计合理，防跑飞）。
2. 门禁命令是 Node 进程，Node 按**整机内存**给自己设堆上限（≈4.3 GB），不知道自己在 3G cgroup 里。
3. `tsc` / `eslint` / `jest` 在本仓库规模下实际内存冲到 3G+ → malloc 在 cgroup 上限失败 → V8 判定堆耗尽 → SIGABRT → coredump。
4. 门禁失败 → 任务失败/重试 → 原样再撞 → coredump 与通知反复累积（12-23 18:43 shell 重启后积压通知一次性涌出）。

另附注（未证实关联，不建议据此行动）：12-23 桌面 Omarchy shell（quickshell）无声退出，用户日志无退出记录、内核也无击杀记录；时间上与 worker 高负载接近，但无证据链，不应在本修复中强行归因。

## 4. 影响面

- 门禁命令死于 OOM ⇒ 任务验证失败 ⇒ 重试再撞，浪费 worker 轮次与 token。
- 通知噪音大（积压爆发一次 10+ 条），干扰真实告警。
- 快照看不影响 master 数据与任务状态机正确性；属"资源预算 vs 门禁需求"缺口。

## 5. 修复建议（供开发 Agent 评估取舍）

按性价比排序，A 是最小改动、收益最大的一项：

### A. 给 worker 内 Node 子进程按预算注入堆上限（推荐先做）

- worker 启动门禁/工具子进程时注入 `NODE_OPTIONS=--max-old-space-size=<budgetMB>`，budget 从 worker 内存预算推导（例如对齐 `memory.high` 的 ~2048MB，留出非堆开销）。
- 效果：V8 在堆内提前 GC / 报 JS 内存错误，而不是靠 cgroup 硬墙撞死；失败形态从"SIGABRT coredump"变成可控的命令失败。
- 注意：`tsc`/`eslint`/`jest` 都是 Node 进程，该注入对三者同时生效；对非 Node 门禁无副作用。
- 该项**跨平台通用**（见第 6 节）。

### B. 门禁分类内存档 + 与内存预算调度联动

- 按"轻门禁 / 重门禁（typecheck、全量 test）"给不同 memory 档；重门禁任务的 worker cgroup 可放宽到 4–6 GiB。
- 与 `docs/design/worker-memory-budget-scheduling.md` 的"签票前内存门"衔接：预算紧张时优先不签重门禁任务，而不是签出去撞死。

### C. OOM 失败分类与退避

- 识别"命令因 V8 OOM / cgroup OOM 失败"这一类结果（stderr 特征 + exit signal），标记为资源性失败。
- 资源性失败不做立即原样重试：退避、降并发，或直接标"需更大内存档"返回给调度层。
- 建议在结果信封里带 `resourceExhausted: true` 之类字段，便于上游决策。

### D. 通知降噪

- 同一 worker/任务的连续 OOM 通知在桌面通知层聚合（如"任务 X 门禁 OOM ×N"）。

### E. 诊断增强（可选）

- 门禁命令的 stderr/退出码当前没有落在 task workspace（本次 `execution/logs` 为空，只能靠 coredump 反推）。建议至少把门禁命令的退出码与最后 N 行 stderr 落盘，OOM 事件再记一条 `memory.events`（cgroup 计数）到任务证据里。

## 6. 跨平台兼容性注意事项（owner 点名，请开发侧重点评估）

本机证据全部来自 Linux + cgroup v2，但 Stratix 目标是多平台 worker，修复时建议明确以下差异：

1. **资源硬限能力不等价**：
   - Linux：cgroup v2（当前实现的 `memory.max/high/oom.group`）。
   - Windows：等价物是 Job Objects（`JOBOBJECT_EXTENDED_LIMIT_INFORMATION` 的内存上限）；现有代码路径不含此实现。
   - macOS：没有 per-process 硬内存限制的通用机制（沙箱/App limits 不适合 worker 场景）。
   - ⇒ 建议把"进程内存限流"抽象成平台能力探测：可用则设硬限；不可用（Windows 无实现、macOS）时**优雅降级为只注入堆预算 + 依赖调度并发控制**，不要让 cgroup 代码在非 Linux 上静默失效或报错。
2. **`NODE_OPTIONS=--max-old-space-size` 是全平台一致的最小抓手**：不依赖 cgroup，三平台行为一致；建议把它作为与平台无关的主修复，cgroup/Job Object 只作为"防跑飞"的附加层。
3. **堆预算显式化**：建议把"每个 worker/门禁的堆预算"做成显式配置（policy/config），Linux 上可缺省从 cgroup 预算推导；非 Linux 用配置值或保守默认。避免"Node 按整机内存自估堆"这个根因在任何平台上复发。
4. **探测与路径差异**：内存余量采集（`MemAvailable`、sysfs 路径）Linux 专属；Windows/macOS 需各自采集器或标注不支持。现有单测已有伪 cgroup 根思路，非 Linux 路径建议用同样手法补测试，保证 CI 在三平台可跑。
5. **验收矩阵**：至少覆盖 Linux（真 cgroup）+ macOS（无硬限，仅 NODE_OPTIONS）+ Windows（可选）三条路径的单元与集成测试。

## 7. 验收标准（建议）

- 复现路径：在 3G cgroup 下跑本仓库 `tsc --noEmit` / `eslint` / 全量 jest，修复后不再产生 node coredump；堆超限时命令以可控失败退出并在结果信封标注资源性失败。
- 重试策略生效：资源性失败不立即原样重试。
- probe-oom 自测保持通过（未被误伤）。
- 非 Linux 平台：cgroup 代码路径被探测跳过/降级，不崩溃、不误设限。

## 8. 明确不建议做的

- 不要为此调大全局 `DEFAULT_WORKER_MEMORY_MAX_BYTES`（会把"防跑飞"护栏一起放松，内存预算调度的意义被稀释）。
- 不要把 probe-oom 内核 OOM 记录当故障处理或去"修"它。
- 不要把 quickshell 退出强行归因到本问题（无证据链）。

## 附录：关键路径

- 崩溃清单：`coredumpctl list --since='7 days ago'`
- 限额实现：`src/app/services/cli-transport/cgroup-limit.ts`（默认值 :104-107；guard 测试 `__tests__/cgroup-limit-guard.test.ts`）
- 预算调度设计：`docs/design/worker-memory-budget-scheduling.md`
- 受影响任务 workspace 示例：`stratix-autopilot-data/task-workspaces/task_1797894913622_12`、`task_1797974053482_23`、`task_1797954746427_37`

## 9. 收编说明（改动 ↔ 验收矩阵条目对照表）

> 本节由修改段（task_1798080294260_21 · 执矩/CC）补写：说明「本报告的每一条验收项」由哪处代码落地、
> 落在哪个提交，便于日后按本表复核。**报告正文一字未改**（只追加本节）。

| 本报告条目 | 落地位置 | 提交 | 证据（回归钉） |
| --- | --- | --- | --- |
| §5-A 堆预算注入（`NODE_OPTIONS=--max-old-space-size`） | 交付门禁执行口：`src/app/services/delivery-gate-service.ts`（`buildGateEnv` / 缺省执行口的 env 组装处） | `62eedf82` | `src/app/__tests__/delivery-gate-memory-budget.test.ts`（重门禁 3072 / 轻门禁 1536 / 显式配置生效） |
| §5-A 堆预算注入（worker 侧：CLI 派生的 npm/jest/tsc） | `src/app/services/cli-transport/spawn-env.ts`（注入）+ `runtime.ts`（生产装配）+ `src/app/services/cli-transport/heap-budget.ts`（预算的单一事实源） | 见战报 `reports/weak-model/task_1798080294260_21.md` §六 | `src/app/__tests__/cli-transport-heap-budget.test.ts`（8 例） |
| §5-B 门禁分类 × 内存档联动预算 | `classifyGateWorkload`（重/轻/其它）× `resolveHeapBudgetPlan`（档位表 + 硬限封顶） | `62eedf82` | `delivery-gate-memory-budget.test.ts`（分类与档位用例） |
| §5-C OOM 失败分类码 + 退避 | `classifyGateFailure`（heap_oom / cgroup_oom / timeout / killed / spawn_failed / nonzero_exit）+ 资源性失败不做原样立即重试（预算能升 ⇒ 下一轮升档；到顶 ⇒ 标「需更大内存档」转副驾） | `62eedf82` | `delivery-gate-memory-budget.test.ts`（分类码 + 退避 + 升档三条管线级用例） |
| §5-D 通知聚合 | 资源性失败聚合成**一行**日志（`门禁资源性失败 ×N`）+ 证据计数；桌面崩溃通知的根因消除靠 A（不再产生 coredump） | `62eedf82` | 同上（聚合行恰好 1 行的断言） |
| §5-E 诊断增强 | `gates.json` 增 `failures`（逐条退出码/超时/分类码）、`memory`（档位/来源/逐条堆预算）、`cgroup`（`memory.events` 计数） | `62eedf82` | `delivery-gate-memory-budget.test.ts`（证据断言） |
| §6 跨平台：堆预算显式化 + 能力探测优雅降级 | `detectMemoryHardLimitCapability`（linux ⇒ cgroup-v2 / win32 ⇒ job-object 未实现 / darwin ⇒ none）+ `degradation` 留痕；显式面 `<dataDir>/gate-memory.json` + `STRATIX_HEAP_BUDGET_MB` / `STRATIX_HEAP_MEMORY_TIER` | `62eedf82` | `delivery-gate-memory-budget.test.ts`（三平台降级用例） |
| §7 资源性失败不立即原样重试 | 同 §5-C | `62eedf82` | 同上 |
| §7 probe-oom 自测保持通过 | **未触碰** `cgroup-limit.ts` / `oomd-exemption.ts` / `cgroup-limit-guard.test.ts` / `oomd-evidence.test.ts` | —— | 零改零弱化 |
| §8 不建议做的三条 | ① 未调大 `DEFAULT_WORKER_MEMORY_MAX_BYTES`（仍是 3 GiB）；② 未把 probe-oom 当故障；③ 未对 quickshell 归因 | —— | 本单 diff 自证 |

复现与对照（同一台机器、同一 cgroup、同一命令）：不带预算 `npx tsc -p tsconfig.app.json --noEmit`
⇒ `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`
（SIGABRT + coredump 形态）；带 `--max-old-space-size=2048` ⇒ 跑完。
