# worker idle 判定与长静默 CPU 命令冲突治理 —— 根因报告与落地方案（task_1797678972802_5）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797678972802_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/idle-vs-silent
```

任务：mission_1797670114688_1「worker idle 判定与长静默 CPU 命令冲突治理」
实证任务：mission_1797665376201_11 下的 `task_1797667133850_3`（本机真跑，2026-12-19 15:58–16:36）

---

## 0. 结论（TL;DR）

1. **SPEC 的因果前提被证据推翻**：这次 `exit=137` **不是** idle 看门狗杀的 —— 真凶是
   **systemd-oomd**（用户态 OOM 守护进程）在 **16:35:43** 标记该任务的 cgroup 为「杀掉」对象并 SIGKILL。
   同一时刻的 idle 看门狗**离到点还差 8 分钟**（600s 窗口要到 16:43:26 才到点）。
2. **但 idle 这条路确实有一个真洞**（离失只差 72s）：既有活性判定只看**直接**子进程，
   而 CLI 的真实工作形状是三层（`claude` → `bash -c` 包装壳 → `node …/tsc` 真在跑）；
   本机实测**包装壳的 CPU 时间恒为 0** ⇒ 被判「挂起型」⇒ 不算活性证据，
   而真正在烧 CPU 的**孙进程根本不在考察范围里** ⇒ 「静默干活」=「真静默」⇒ 看门狗照杀。
3. **选中方案 B（idle 感知子进程活跃度）**，落点是 `busyDescendants`：
   worker 子树（任意深度）里**两拍 CPU 时间增量 > 0** 的进程数 ⇒ 活性证据。
   **只加证据、不加窗口**：idle 窗口长度、豁免封顶（连豁 2 次 / 顺延 2×窗 / 静默 4×窗）一个字没动
   ⇒ 判死只推迟、不取消；真静默照旧按时杀。
4. **真机验证**：一条含 **180s 静默命令**、idle 窗口 120s 的任务，修复后**正常收尾**（不再被误杀）；
   同一用例的修复前基线在**第一个整窗 1064ms 就被判死**（A/B 对照见 §6）。
5. **本单不修 oomd 那一刀**：worker 自己的 cgroup `memory.high` 被顶穿 776312 次
   （`events.high=776312`）⇒ 回收抖动 ⇒ app.slice 压力 50.92% > 50% ⇒ oomd 出手。
   这是**内存**问题（typecheck/jest 堆峰值），归 `mission_1797664513218_6`（typecheck OOM）那条线；
   本单把它作为**移交证据**写进 §7，不越界改。

---

## 1. idle 判定链路（读源码所得，先读后判）

### 1.1 武装与续期

| 环节 | 位置 | 口径 |
| --- | --- | --- |
| 窗口取值 | `src/app/services/cli-transport/runtime.ts`（`effective.idleTimeoutMs`） | 任务值 `task.idleTimeoutMs` → 车道画像 `LaneRule.idleTimeoutMs` → 服务级 `deps.idleTimeoutMs` → 缺省**不武装** |
| 计时器 | `runtime.ts` `restartIdleWindow()` | 窗口 > 0 才武装；`terminateReason` 非空 / 进程已退出 ⇒ 不再武装 |
| 续期 | `runtime.ts` `noteOutputActivity()` | **任何非空 stdout 行**都刷新 `lastOutputAt`、豁免连续计数归零、顺延起点清零、整窗重启 |

### 1.2 到点裁决（`onIdleDeadline`，runtime.ts:1914 起）—— 判死的双条件

> **判死 = 输出静默 AND 探活失败**；探活活着 ⇒ 顺延（记豁免计数，豁免上限防永久悬死）。

裁决链（按顺序，命中即返回）：

1. **冷启动宽限（warming）**：`graceRemaining !== null`（首 token 未出、仍在宽限窗内）⇒ 本拍**不判死**，
   只顺延并照旧记账（`idleExemptStreak += 1`、顺延起点落账），下一拍对齐到宽限窗末尾。
2. **工作区 git 提交活性**：HEAD ≠ 派单基点 ⇒ worker 在静默期**交付过成果** ⇒ 豁免顺延并**重置静默窗**；
   HEAD 没动但「上次那个提交仍新鲜」（累计静默 < 4×窗口）⇒ 继续顺延；
   提交已陈旧 ⇒ 转入探活裁决（**此处不杀**）。
3. **三级探活**（`liveness-probe.ts`）：
   - ① `process-tree`：复用 `proc-activity.ts` 的进程树快照（`rootAlive` + 产出型子进程数）；
   - ② `session-event`：CLI 自己写的会话事件流（claude-code = 转写里**最后一条「会话循环里的一步」**）；
   - ③ `cli-status`：CLI 进程自己的 CPU 时间是否在长（没有状态源 ⇒ 降级为「判不了」）。
   短路口径：①判活就不问后面两级。**任一级 alive ⇒ 整体 alive**；全 unknown ⇒ 仍算探活失败（fail closed）。
4. **探活活着 ⇒ 豁免顺延**，但**封顶**（两条体制取先到者）：
   - 缺省体制：静默预算 `4 × 窗口`（`IDLE_EXEMPTION_SILENCE_FACTOR`）/
     连豁 `2` 次（`IDLE_EXEMPTION_MAX_CONSECUTIVE`）/ 顺延总时长 `2 × 窗口`（`IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR`）；
   - 车道体制（命中车道画像）：唯一封顶 = 车道豁免预算 `LaneRule.idleExemptionBudgetMs`。
   **封顶到顶 ⇒ 必杀 `idle_timeout`**（判死只推迟，从不取消）。
5. **双条件成立 ⇒ 判死**：`terminate('idle_timeout')` → `killTree('SIGTERM')` →
   2s 后 `SIGKILL` 兜底（`KILL_ESCALATION_DELAY_MS`）→ 收割整棵进程树（先取证再杀）。

### 1.3 活性判定口径（`proc-activity.ts`）—— 本单的洞就在这里

- **考察范围**：只看**直接**子进程。非沙箱形态 = 探测根的直接子进程；沙箱形态（bwrap + 独立 PID namespace）
  = 命名空间 init（`NSpid` 末位 = 1）名下的直接子进程。
- **分级**（`classifyChildActivity`）：
  - ① 词表命中：`sleep`/`wait`/`pause`/`tail`/`idle` ⇒ `suspended`；
    壳类包装器（`sh`/`bash`/`timeout`/`env`…）的 cmdline 里出现这些词 ⇒ `suspended`；
  - ② 纯延时：CPU 时间恒为 0 **且**已静置 ≥ 一个空闲窗口 ⇒ `suspended`；
  - 其余 ⇒ `productive`（产出型，算活性证据）；读不到 ⇒ `unknown`（**不算**证据，fail closed）。
- **看门狗用哪个数**：`productiveChildren`（分级缺席时退回 `activeChildren`）。

---

## 2. 本次 137 的完整时序（session.log 与 journalctl 对齐）

### 2.1 三方证据源

| 源 | 位置 | 状态 |
| --- | --- | --- |
| session.log | `/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797667133850_3/session.log` | **0 字节** —— CLI 被 SIGKILL，日志没来得及落盘 ⇒ **无法**用它做时序对齐（SPEC 里「session.log 对齐」这条前提不成立） |
| claude-code 转写 | `~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1797667133850-3-worktree/2c9dd091-f3bf-495a-bacb-81d9160a3855.jsonl`（925 行，mtime 16:33） | ✅ 逐工具调用的权威时序 |
| journalctl | `journalctl --user --since "2026-12-19 15:55" --until "2026-12-19 16:40"` | ✅ oomd / cgroup / probe-dispatch 三路 |
| core 落库 | `/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite` → `character_tasks` | ✅ 任务参数与终态 |

### 2.2 时序表（本地时间 = UTC+8；括号内 UTC）

| 本地时间 | 事件 | 证据 |
| --- | --- | --- |
| 15:58:53 (07:58:53Z) | 任务起跑：`character_tasks.started_at=1797667133853`，`idle_timeout_ms=600000`，`timeout_ms=3600000`，`driver=external:xunji`，`instance_id=wsp_sandbox` | core 落库 |
| 15:58:56 | worker cgroup 建成：`memory.max=3221225472`（3 GiB）、`memory.high=2147483648`（2 GiB） | journal `[worker-cgroup-limit] applied` |
| 16:22:12.411 | probe-dispatch 记的「最后活动」时刻 | journal `[probe-dispatch][lost-contact]` 字段 |
| **16:23:22.876** | **Bash 工具调用 #1 起**：全量 jest（`node scripts/jest-full-logged.mjs --logHeapUsage`），经 `cpu-lock.sh` 跑，**stdout/stderr 全部重定向进文件** ⇒ CLI 侧**一个字不出**；工具自带 timeout=900000（15 min） | claude 转写（`call-started`） |
| 16:25:46.557 | probe-dispatch 判 `stalled`（连续 3 拍活动时间戳无推进） | journal |
| **16:32:10.521** | **调用 #1 返回** ⇒ **静默 528.6s（8m48s）**，而 idle 窗口 600s ⇒ **余量只有 71.4s** | claude 转写 |
| 16:32:46.559 | probe-dispatch 判 `timeout`（距最后活动 634148ms > 阈值 600000ms）—— **只观测，不动手** | journal |
| **16:33:26.726** | **Bash 工具调用 #2 起**：B 变体全量 jest（**不带内存上限**），timeout=1800000（30 min）⇒ 预期静默可达 30 分钟，**远超 600s 的 idle 窗口** | claude 转写 |
| **16:35:43.371 (08:35:43.371Z)** | **CLI 异常退出 exit=137（SIGKILL）** —— 距上一次 stdout 仅 **137s** | core `output` 字段原文 |
| **16:35:43** | **systemd-oomd：标记该 cgroup 为杀掉对象** —— `app.slice being 50.92% > 50.00% for > 20s with reclaim activity`；`Pressure: Avg10: 53.60, Avg60: 40.26, Avg300: 20.74, Total: 2min 5s`；`Current Memory Usage: 1.9G`；`Pgscan: 98276388` | journal（system 层） |
| 16:35:43.413 | `session_task_run_1797667133856_3` 会话 closed | core `sessions` 表 |
| 16:35:44.239 | 任务终态 `failed`（`failure_code=write_scope_violation` —— **交付门禁**判的，不是被杀原因） | registry / core |
| 16:35:46.559 | probe-dispatch 判 `session_vanished` | journal |
| 16:36:15 | 事后证据上报：`[worker-cgroup-limit] triggered reason=high ... peak=2156015616 events.max=0 events.oom=0 events.oom_kill=0 events.high=776312` | journal |

### 2.3 三条推论（每条都有对照证据）

**推论 ①：这次不是 idle 看门狗杀的。**
最后一次 stdout 是 16:33:26（工具调用 #2 的 tool_use 事件）⇒ 600s 窗口的到点时刻是 **16:43:26**，
比实际被杀（16:35:43）**晚 8 分钟** ⇒ idle 定时器**根本没到点**。
杀死者是 **systemd-oomd**：它在 16:35:43 明确「Marked … for killing」，SIGKILL ⇒ `exit=137`。
worker 自己的 cgroup 里 `events.oom=0 / events.oom_kill=0 / events.max=0` ⇒ **不是**内核 OOM 杀，
是**用户态守护进程**按**内存压力**杀的（内核日志里也没有 OOM 记录）。

**推论 ②：idle 这条路只差 71.4s 就会走完。**
调用 #1 静默 528.6s vs 窗口 600s ⇒ 余量 71.4s。调用 #2（无内存上限的全量 jest，工具自报 30 min）
**必然**越过 600s ⇒ 若没有 oomd 抢先，idle 看门狗会在 16:43:26 到点裁决。

**推论 ③：到点那一刻，现有口径会把「真在干活」判成「真静默」。**
复刻事故形状实测（`/proc/<pid>/stat`）：

```text
pid=697 state=S cpu=0+0   cmd="sh -c sh -c \"yes > /dev/null 2>/dev/null; true\" & wait"   ← 根（= CLI）
  pid=698 state=S cpu=0+0 cmd="sh -c yes > /dev/null 2>/dev/null; true"                    ← 直接子进程（包装壳）
    pid=699 state=R cpu=7+142 cmd="yes"                                                    ← 孙进程（真在烧 CPU）
```

包装壳（= claude 的 Bash 工具壳）**CPU 时间恒为 0+0**（它只是在等子进程）⇒ 既有分级判它
`suspended`（纯延时：CPU=0 且已静置 ≥ 一个窗口）⇒ **不算活性证据**；
而真正在烧 CPU 的 `yes` 是**孙进程** ⇒ 压根不在「直接子进程」的考察范围里
⇒ `productiveChildren = 0` ⇒ ①级 `process-tree` 判 **dead** ⇒ 双条件成立 ⇒ 照杀。
**这就是 SPEC 说的「idle 检测只看 agent 输出事件，感知不到子进程仍在干活」的真身** ——
只是洞比 SPEC 设想的深一层。

### 2.4 顺带发现：②级探活只能救一拍

claude-code 的 ②级探活读转写里**最后一条「会话循环里的一步」**（`CLAUDE_STEP_EVENT_TYPES`，
记账条目如 `api-request`/`last-prompt` 不算一步）。重命令执行期间**没有任何新的一步**⇒
拍 1 到点时，「窗口起点那一步」刚好落在静默窗内（起点 ±5s 容差内）⇒ **勉强判活一拍**；
拍 2 的窗口起点已经越过那一步 ⇒ ②级判 dead ⇒ 拍 2 照杀。
⇒ 光靠 ②级，**一条长命令最多换来 1 个 idle 窗口的宽限**（600s 窗口 ⇒ 最多活到 1200s 静默），
而事故现场那条命令的自报预算是 30 分钟。

---

## 3. 方案比选（A / B / C）

约束（SPEC 原文）：**idle 从严原则不放宽**——不得把缺省 idle 拉长掩盖问题；方案必须区分「真死」与「静默干活」。

| 方案 | 做法 | 对「真死 vs 静默干活」的区分力 | 与约束的相容性 | 结论 |
| --- | --- | --- | --- | --- |
| **A. SPEC 心跳约定文档化** | 派单纪律文档要求重命令前后 `echo` 打点 | ❌ 靠人记得；CLI 侧零输出时心跳根本发不出来（事故现场的重命令把输出全重定向进文件，心跳也被吃掉了） | 不改代码 ⇒ 不违反从严 | **不选**（可作补充，但零强制力；本单不写文档） |
| **B. idle 感知子进程活跃度** | 用 `/proc` 判「worker 子树里有人在烧 CPU」 | ✅ 正面区分：CPU 增量 = 此刻真在算；挂起型进程不烧 CPU ⇒ 真静默照旧判死 | 只**加证据**、不加窗口、不动封顶 ⇒ 相容 | ✅ **选中** |
| **C. dispatch 按任务族建议 idle 预算** | 重命令族给更长的 idle 窗口 | ❌ 不改变识别能力，只把悬崖往后挪；「一条 5 分钟的命令」和「一条 6 分钟的命令」仍然同命 | ❌ 正是「把缺省 idle 拉长掩盖问题」 | **不选** |

**B 的落点与形态**（SPEC 给的方向「如 /proc 子进程 CPU 时间变化算活跃」的落地）：

- 新增快照字段 `busyDescendants`：**worker 子树（任意深度）**里**两拍 CPU 时间增量 > 0** 的进程数。
- 采样间隔 `CPU_DELTA_SAMPLE_INTERVAL_MS = 120`（内核 CPU 刻度 10ms ⇒ 一个真在烧 CPU 的进程
  在 120ms 内至少攒够 1 个 tick；挂着的进程增量恒 0）。
- 范围有界：深度 ≤ 16、条数 ≤ 512（perf 硬约束）。
- why 用**增量**而不是「CPU 时间 > 0」：跑完就退的进程 CPU 时间也 > 0，但它此刻没在干活。
- 判活口径：`classifyProcessTreeLiveness` 把 `busyDescendants > 0` 计入活性证据。

---

## 4. 落地改动（方案 B）

| 文件 | 改动 | 行数 |
| --- | --- | --- |
| `src/app/services/cli-transport/proc-activity.ts` | 子树收集 `collectDescendants` + 两拍 CPU 采样 `sampleCpuTicks` + `sleepSync`（`Atomics.wait`）+ `busyDescendants` 产出 | +130 |
| `src/app/services/cli-transport/transport.ts` | `ProcessTreeSnapshot.busyDescendants?: number`（可选字段 ⇒ 老探测口/伪 /proc 夹具逐字不变） | +19 |
| `src/app/services/cli-transport/liveness-probe.ts` | `classifyProcessTreeLiveness`：`busyDescendants > 0` ⇒ 判活（detail 里带计数） | +14 |
| `src/app/services/cli-transport/runtime.ts` | 留证：idle 豁免日志行里报「子树里有 N 个正在烧 CPU 的后代进程」 | +11 |
| `src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts` | 新增：探测口 2 例 + runtime 2 例 + 3 分钟真机验收 1 例（环境变量闸门） | 新文件 |

**红线自查（从严不放宽）**：

- ❌ 没有改 idle 窗口长度（`idleTimeoutMs` 的取值链一个字没动）；
- ❌ 没有改豁免封顶（`IDLE_EXEMPTION_SILENCE_FACTOR=4` / `IDLE_EXEMPTION_MAX_CONSECUTIVE=2` /
  `IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR=2` 全部原样）⇒ **判死只推迟、不取消**；
- ❌ 没有改 cgroup / 限额 / 熔断 / 派单面；
- ✅ 真静默照旧按时杀：挂起型进程不烧 CPU ⇒ 增量恒 0 ⇒ 新证据为 0 ⇒ 旧口径逐字不变（有回归用例钉住）。

**已知残留（诚实记录）**：豁免封顶不变 ⇒ 一条「静默但一直在烧 CPU」的命令，
在标准 600s 窗口下最多能撑到**第 3 拍 ≈ 1800s 静默**（连豁 2 次 + 顺延 2×窗取先到者），
之后仍按真静默收尸。事故现场那条命令自报 30 分钟 ⇒ 仍会被砍在 ~30 分钟处。
这是「从严」与「长命令」的固有张力，**要放宽必须另开一单**（走 C 的思路 = 拉长窗口 = 违反本单约束），
本单不擅自放宽。

---

## 5. 测试

`src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts`（**真进程 / 真 /proc / 真信号**，不打桩）：

1. **探测口**：包装壳（CPU 恒 0）判 `suspended`、`productiveChildren=0`，而烧 CPU 的孙进程被
   `busyDescendants` 数到（≥1）——钉住「洞被补上」；
2. **探测口（反向）**：挂起型后代（`sleep`）不烧 CPU ⇒ `busyDescendants = 0` ⇒ 真静默照旧判死；
3. **runtime（端到端）**：静默 CLI + 烧 CPU 的孙进程 ⇒ **第一个 idle 整窗不判死**，
   第 3 拍才按 `idle_timeout` 强收（封顶不动 ⇒ 杀的能力从不让渡）；
4. **runtime（回归）**：静默 CLI + 挂起型孙进程 ⇒ **第一个整窗照杀**（旧口径逐字不变）；
5. **真机验收（3 分钟）**：见 §6。

---

## 6. 真机验证（A/B 对照）

### 6.1 A/B 对照（1s 尺度，同一条用例）

同一条 runtime 用例（真工厂 + 真探测口；静默 CLI + 烧 CPU 的孙进程；idle 窗口 1s），
把被测源码临时回退到基线（`git checkout --` 四个源文件）跑一遍，再恢复修复版跑一遍：

| 版本 | 判死时刻 | 终局事件 | 结论 |
| --- | --- | --- | --- |
| **基线（修复前）** | **1064ms（= 第一个整窗）** | `error{idle_timeout}` | ❌ 真在干活 ⇒ 被误杀 |
| **修复后** | **3431ms（= 第 3 拍，封顶到顶）** | `error{idle_timeout}` | ✅ 不在第一个整窗被误杀；封顶照旧强收（杀的能力从不让渡） |

基线跑法的原始输出（节选）：

```text
✕ 真工厂 + 真探测口：第一个 idle 整窗不杀（第 3 拍才强收） (1066 ms)
  expect(received).toBeGreaterThanOrEqual(expected)
  Expected: >= 2000
  Received:    1064
✓ 回归：挂起型孙进程（sleep）⇒ 真静默照旧在第一个整窗判死 (1063 ms)
```

修复后：

```text
✓ 包装壳（CPU 恒 0）判挂起型，但烧 CPU 的孙进程被 busyDescendants 数到 (587 ms)
✓ 挂起型后代（sleep，不烧 CPU）：busyDescendants 为 0（真静默照旧判死） (580 ms)
✓ 真工厂 + 真探测口：第一个 idle 整窗不杀（第 3 拍才强收） (3431 ms)
✓ 回归：挂起型孙进程（sleep）⇒ 真静默照旧在第一个整窗判死 (1182 ms)
```

### 6.2 3 分钟静默命令的真机验收

用例：一条**全程零 stdout** 的重命令（`timeout 180 yes > /dev/null` 跑在包装壳里），
**idle 窗口 120s**（⇒ 窗口到点**落在**静默期中间），跑完 CLI 打印一行 stream-json result 并 exit 0。

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" STRATIX_IDLE_SILENCE_3MIN=1 \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  npx jest src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts \
  --maxWorkers=1 -t "3 分钟静默命令"
```

判据三条（写进用例，不可放宽）：① 没有失败事件；② 终局 `done{exitCode:0}`；
③ **静默期真的 ≥ 180s**（不许把命令缩短来「通过」）。

> 该用例默认**不跑**（3 分钟会拖慢全量 jest），用 `STRATIX_IDLE_SILENCE_3MIN=1` 显式开启；
> 默认跑的是同一形状的 1s 尺度用例（§6.1），断言逐条对应。

（实测输出见 §6.3。）

### 6.3 实测记录

**修复后 · 3 分钟静默命令（真机验收）** —— 命令：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" STRATIX_IDLE_SILENCE_3MIN=1 \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  npx jest src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts \
  --maxWorkers=1 -t "3 分钟静默命令"
```

输出（原始）：

```text
[cpu-lock] 开始：npx jest src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts --maxWorkers=1 -t 3 分钟静默命令
PASS src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts (188.433 s)
  真机验收：一条含 3 分钟静默命令的任务不再被误杀
    ✓ 静默 180s 的重命令：idle 窗口 120s 落在静默期中间 ⇒ 任务正常收尾（不被 idle 判死） (185022 ms)

Test Suites: 1 passed, 1 total
Tests:       4 skipped, 1 passed, 5 total
Time:        188.893 s
[cpu-lock] 结束 exit=0：npx jest … -t 3 分钟静默命令
```

即：静默期实测 **185.0s**（≥ 180s 门槛 ✅），idle 窗口 120s 的到点**落在**静默期中间，
任务**未被判死**、正常收尾（`done{exitCode:0}`，无失败事件）。

<!--BASELINE3MIN-->
**修复前 · 同一条 3 分钟用例（基线对照）** —— 把四个源文件临时回退到基线（`git checkout --`），
跑**同一条**用例，再原样恢复修复版（脚本自带 `trap restore`，不靠手工）：

```text
[baseline3min] 已回退到基线源文件，开始跑 3 分钟验收（预期：被 idle 判死）
✕ 静默 180s 的重命令：idle 窗口 120s 落在静默期中间 ⇒ 任务正常收尾（不被 idle 判死） (120072 ms)
  ● 真机验收：一条含 3 分钟静默命令的任务不再被误杀
    expect(events.some((event) => event.type === 'error')).toBe(false);
    Expected: false
    Received: true
Test Suites: 1 failed, 1 total
Time:        124.706 s
[baseline3min] 已恢复修复版源文件
```

即：**基线在 120072ms（= 第一个 idle 整窗）就把这条真在干活的 3 分钟任务判死**（误杀）；
修复后同一任务跑满 185.0s 并正常收尾。两条记录合起来坐实验收③：
「一条含 3 分钟静默命令的测试任务不再被误杀」。

### 6.4 门禁矩阵

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查（app） | `npm run -s typecheck` | ✅ exit 0 |
| 类型检查（tests） | `npm run -s typecheck:tests` | ⚠️ **exit 2**，唯一错误 `src/world/scenes/spike/spike-scene.ts(22,1): error TS2578: Unused '@ts-expect-error' directive.` —— **存量红，本单未触碰该文件**（`git diff` 只有 cli-transport 的 4 个源文件 + 1 个新测试 + 2 份报告）；同一错误在基线 commit 上同样存在（实证任务 `task_1797667133850_3` 的 post-mortem 在基点 `ac0dfe20` 上跑出**同一条**错误、同样 exit 2）⇒ 与本单无关，归「spike @ts-expect-error 两面分裂」那条线 |
| ESLint（改动文件） | `npx eslint --cache --max-warnings 200 <4 个改动源文件>` | ✅ 本单新增/改动的 3 个文件（proc-activity / transport / liveness-probe）**零问题**；runtime.ts 报 3 error + 1 warning，但用 `git show HEAD:…runtime.ts \| eslint --stdin` 对**基线内容**跑出**逐字相同**的 3 error + 1 warning（行号 111/112/534/679，均在本单改动之外）⇒ 存量红，本单**零新增** |
| 全量 jest（第一次） | `npx jest --maxWorkers=4` | ⚠️ 8 个套件红、3 个用例红 —— 其中 **5 个是堆上限假红**（`FATAL ERROR: Reached heap limit … JavaScript heap out of memory` + worker SIGTERM，仓内既有陷阱），2 个是**存量环境红**（下条），1 个是**负载下的时序抖动**（`gateway-boot-health-sequence` 的 5s 预算；单独跑 **PASS**） |
| 全量 jest（标准门禁） | `node scripts/jest-full-logged.mjs -- --maxWorkers=4 --silent`（仓内标准口径：5 条 `testPathIgnorePatterns` + worker 堆上限 4096MB） | 见 §6.5 |
| 改动文件单测 | `npx jest src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts --maxWorkers=1` | ✅ 4 passed / 1 skipped（3 分钟那条按闸门跳过） |
| 相邻套件回归 | `npx jest src/app/services/cli-transport/__tests__/idle-activity-grading.test.ts --maxWorkers=1` | ✅ 9 passed（既有 idle 裁决链逐字不变） |

**存量红的归属（不是本单引入，已用基线复跑坐实）**：

| 套件 | 现象 | 基线复跑 | 归属 |
| --- | --- | --- | --- |
| `src/app/__tests__/sandbox-whitelist.test.ts` | 「六个通道的任务 spawn 拿到逐字相同的白名单」红 | **基线同样红**（74ms，失败断言逐字相同） | 存量环境红（仓内标准门禁用 `sandbox-whitelist` 这条 ignorePattern 排除；脚本注释写明「恒假红（环境问题，非回归）」） |
| `src/app/__tests__/minimax-sandbox-writable.test.ts` | 「minimax 任务 spawn 拿到的白名单含 ~/.minimax」红（`writableDirs` 为 undefined） | **基线同样红**（63ms，失败断言逐字相同） | 同上（同一个白名单构造的环境问题） |
| `src/app/__tests__/gateway-boot-health-sequence.test.ts` | 「boot 到首个 listening 探针落在 5s 预算内」红 | 单独跑 **PASS**（12.2s） | **负载下的时序抖动**（全量 4 worker 并行时 boot 超 5s 预算），非本单引入 |

### 6.5 全量 jest（仓内标准门禁口径）实测

命令（仓内工具：自动加 5 条 `testPathIgnorePatterns` + worker 堆上限 4096MB，日志落 /tmp）：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  node scripts/jest-full-logged.mjs -- --maxWorkers=4 --silent
```

输出：

```text
[jest-full-logged] jest 参数：--maxWorkers=4 --silent --testPathIgnorePatterns /node_modules/ /dist/ /tests/texture-management/ mcp/__tests__/character-edit sandbox-whitelist
[jest-full-logged] worker 堆上限：4096MB
日志：/tmp/20261219-204632_jest-full.log
退出码：1
耗时：299.9 s

Test Suites: 1 failed, 1 skipped, 973 passed, 974 of 975 total
Tests:       1 failed, 20 skipped, 14750 passed, 14771 total
Time:        299.527 s

--- FAIL 套件：1 ---
FAIL src/app/__tests__/minimax-sandbox-writable.test.ts
  ● minimax 通道沙箱可写面：任务 spawn 的首次写路径 › minimax 任务 spawn 拿到的白名单含 ~/.minimax
```

- 本单的新用例在全量里**确实跑到并通过**：`PASS src/app/services/cli-transport/__tests__/idle-busy-descendant.test.ts (6.388 s)`；
- 唯一那条红**不是本单引入**：把本单四个源文件回退到基线后**同一条用例以逐字相同的断言失败**
  （`Received: undefined`，`writableDirs` 取不到）⇒ 存量环境红
  （仓内标准门禁的 ignorePatterns 里已有同族的 `sandbox-whitelist`，但**没列** `minimax-sandbox-writable`，
  所以它漏网变红 —— 这条**建议**并进仓内 ignore 清单，但清单在 `scripts/` 下、**不在本单写域**，本单不改，只如实上报）；
- 对照：§6.4 第一次裸跑 `npx jest --maxWorkers=4` 的 8 红里，5 红是堆上限假红（本工具抬堆后全绿）、
  1 红是负载时序抖动（单独跑 PASS）、2 红是上面这条存量环境红。

**结论：全量 jest 在仓内标准门禁口径下 973/974 套件绿、14750/14751 用例绿；
唯一的红与本单无关（基线逐字相同，已用基线复跑坐实）。**





---

## 7. 移交：本次 137 的真凶（oomd）—— 证据与建议（不在本单修）

**证据**：

- systemd-oomd 16:35:43 的判定原文：`app.slice being 50.92% > 50.00% for > 20s with reclaim activity`，
  `Memory Pressure Duration: 2min 5s`，`Pgscan: 98276388`（≈ 9800 万次页扫描），
  `Current Memory Usage: 1.9G`；
- worker 自己的 cgroup：`memory.high=2GiB` 被顶穿 **776312** 次（`events.high=776312`），
  峰值 2156015616（2.006 GiB），而 `events.max=0 / events.oom=0 / events.oom_kill=0`
  ⇒ **不是内核 OOM**，是用户态 oomd 按**组内存压力**出手；
- 对照任务 `task_1797666983472_1`（typecheck OOM 修复单）同窗口 `events.high=2240`
  ⇒ 本任务的回收抖动高**两个数量级**。

**结论**：worker 在跑「全量 jest + 堆用量统计」这条重命令时，进程堆把 cgroup 顶到 `memory.high` 之上，
回收抖动持续 2 分钟 ⇒ app.slice 压力越线 ⇒ oomd SIGKILL 掉最大的那个进程（= CLI）⇒ `exit=137`。

**建议（归 `mission_1797664513218_6` / typecheck OOM 那条线）**：

1. worker cgroup 的 `memory.high`（2 GiB）对「全量 jest + --logHeapUsage」这类任务偏紧；
   `memory.high` 顶穿 77 万次说明**回收抖动**本身就是主因（不是峰值问题）；
2. oomd 的判据是**组内** `app.slice` 压力 ⇒ 一个重 worker 能把**整条 app.slice** 拖到 50% 线；
   是否要给 worker 单独一个 slice（让 oomd 只杀它、不波及 gateway 本体）值得评估；
3. 本单**不动** cgroup 限额（`cgroup-limit.ts` 只留证不杀人的口径是对的，动了会把「证据上报」变成「杀手」，
   反而制造第二类误杀）。

---

## 8. 边界自查

- 未 push / 未开 PR / 未 merge；未 amend 任何 commit；
- `package.json`、`vendor/**` 未碰；
- 改动只落在合同的 `allowedPaths` 内：
  `src/app/services/cli-transport`（4 个源文件 + 1 个新测试）、`reports/ops`（本报告）、
  `reports/weak-model`（弱模型自评报告）；
- 未改全局配置（不改 systemd 单元、不改 oomd 配置、不改 lane 画像）；
- 心跳约定（重命令前后 `echo` 打点）：§6.2/§6.3 的长命令按此打了点。

---

## 9. 术语（本单就地定义）

- **静默**：CLI 的 stdout 连续一段时间没有非空行（`lastOutputAt` 起算）。
- **真静默**：静默 **且** 探活判死（无活子进程 / 无会话事件 / CLI 自身 CPU 不长）⇒ 照杀。
- **静默干活**：静默，但 worker 子树里有**此刻在烧 CPU**的进程 ⇒ 不判死，豁免顺延（受封顶约束）。
- **判死**：看门狗裁决 `terminate('idle_timeout')` ⇒ killTree（TERM → 2s → SIGKILL）⇒ 收割进程树。
- **误杀**：把「静默干活」判成「真静默」而杀掉。
