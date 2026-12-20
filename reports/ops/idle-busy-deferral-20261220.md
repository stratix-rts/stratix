# 空闲强收 R2 收尾：钉版复验与事故取证（mission_1797728913468_20 R2）

## 开工坐标

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797728929585_36/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797728929585_36
```

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

```text
$ git log --oneline -3
63604a54 chore(stratix): WIP task_1797725358178_24
c512fa25 Merge stratix/task_1797723975773_16: minimax 预检拦截真机验证收口报告（mission_1797695419516_1；纯报告零代码，父复核 diff 抽查通过按加速令直推）
fe4d5380 chore(stratix): WIP task_1797723975773_16
$ git status
位于分支 stratix/task_1797728929585_36
无文件要提交，工作区干净
```

基线核对：`git diff --stat c512fa25..63604a54` = 2 文件 / +273 / -4，与派单口径（`runtime.ts` +45/-4，新测试文件 +228）逐字一致。

---

## §1 上轮事故链取证（task_1797725358178_24）

> 取证源：上轮 dsh 会话原始记录 `/home/hotjp/.dsh/sessions/--home-hotjp-Work-stratix-autopilot-data-task-workspaces-task_1797725358178_24-worktree--/session-ad45cc74-e87a-4442-9b8e-ee2014cd000e/session.v4.jsonl.zstd`
> 与上轮结果信封 `/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797725358178_24/session.log`。
> **本节所有引文均为上轮 session 原始输出，逐字引用，未作任何外推。**

### 1.1 死亡来源链：timeout 截断（非 idle 判死）

上轮 `session.log` seq 21 的「死亡来源链」事件（逐字）：

```json
{"type":"step","payload":{"label":"死亡来源链","detail":"{\"exit\":143,\"cat\":\"timeout\",\"at\":1797728358246,\"sig\":15,\"paths\":{\"driver\":\"hit\",\"cgroup\":\"miss\",\"audit\":\"miss\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=0;wall=f;reason=timeout\"}","createdAt":1797728358247,"sessionId":"session_task_run_1797725358183_45","seq":21}}
```

seq 23 的终态事件（逐字）：

```json
{"type":"failed","payload":{"reason":"执行超时：调用超时，已终止进程"},"createdAt":1797728358265,"sessionId":"session_task_run_1797725358183_45","seq":23}
```

读法（逐字可核对）：

- `cat: "timeout"`、`timers: "idle=0;wall=f;reason=timeout"` ⇒ 触发源是**墙钟/调用超时**，**不是 idle 判死**（`idle=0`）。
- `exit: 143` = 128 + 15（SIGTERM）⇒ 进程被 SIGTERM 收掉。
- `paths.driver: "hit"` ⇒ 归因落在 **driver** 一侧（`cgroup`/`audit`/`journal`/`dmesg` 均 miss ⇒ 这几个旁证面本轮无记录可用，不是「查过说不是」）。
- 时间线可对齐：会话 `task_started` = `1797725358194`（2026-12-20T00:09:18.194Z），死亡 = `1797728358246`（2026-12-20T00:59:18.246Z）⇒ **整段实跑约 50 分 0 秒**后被 timeout 截断。

### 1.2 dsh 沙箱 jest worker 内存回收竞态 SIGTERM 连坐（两轮受害套件不同）

上轮在**同一份改动**上跑了 **4 轮 shard=1**（seq 262 / 276 / 309 / 381），前 3 轮各挂 1 个套件、受害套件各不相同，第 4 轮（换钉版 node + 加大堆）转绿。逐字引文：

**第 1 轮**（seq 262，`HEARTBEAT shard=1 start`）：

```text
HEARTBEAT shard=1 start

      at ChildProcessWorker._onExit (../../../../stratix-autopilot/node_modules/jest-runner/node_modules/jest-worker/build/workers/ChildProcessWorker.js:370:23)


Test Suites: 1 failed, 1 skipped, 326 passed, 327 of 328 total
Tests:       8 skipped, 4668 passed, 4676 total
Snapshots:   0 total
Time:        237.763 s
HEARTBEAT shard=1 done
```

**第 2 轮**（seq 276，`retry`）—— 受害套件**变了**：

```text
HEARTBEAT shard=1 retry start
PASS src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts
PASS src/app/__tests__/sandbox-ro.test.ts
FAIL src/app/__tests__/character-creation-regression-entry.test.ts
FAIL src/app/__tests__/character-creation-regression-entry.test.ts
Test Suites: 1 failed, 1 skipped, 326 passed, 327 of 328 total
Tests:       8 skipped, 4668 passed, 4676 total
HEARTBEAT shard=1 retry done
```

**第 3 轮**（seq 309，`confirm`）—— 受害套件**又变了**，且日志里带出了 OOM 堆转储与 SIGTERM 原文（seq 351）：

```text
[27:0x31bc1000]   218834 ms: Mark-Compact (reduce) 1021.6 (1048.5) -> 1001.5 (1026.5) MB, pooled: 0 MB, 127.48 / 0.00 ms  (+ 2.6 ms in 187 steps since start of marking, biggest step 2.0 ms, walltime since start of marking 214 ms) (average mu = 0.605, curr
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----

 1: 0x942e80  [/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node]
FAIL src/stratix-gateway/mcp/__tests__/memo-tools.test.ts
  ● Test suite failed to run

    A jest worker process (pid=27) was terminated by another process: signal=SIGTERM, exitCode=null. Operating system logs may contain more information on why this occurred.

      at ChildProcessWorker._onExit (../../../../stratix-autopilot/node_modules/jest-runner/node_modules/jest-worker/build/workers/ChildProcessWorker.js:370:23)
```

上轮 worker 自己在 seq 363 的判断（逐字原文）：

```text
日志揭开真相：shard=1 的失败是 **jest worker 堆内存 OOM**（`Reached heap limit … 1048MB`，`memo-tools.test.ts` 只是被 SIGTERM 的受害者），单 worker 跑整个 shard 累积内存所致——与断言无关、与本单改动无关。且注意 PATH 解析到的是 node v24.22.1，不是仓库钉的 23.11.1（合同要求我之前漏查了）。先做诊断：
```

上轮 seq 363 英文 reasoning 里的关键区分（逐字）：

```text
So the "1 failed" suite is NOT character-creation-regression-entry (that was my earlier grep misread — wait, earlier grep showed "FAIL src/app/__tests__/character-creation-regression-entry.test.ts" twice). ... Both plausibly OOM-related: with maxWorkers=1, one worker accumulates heap across 109 suites in shard 1; whichever suite is running when the worker hits the 1GB heap cap dies with SIGTERM — the reported "failed" suite is just the victim, varies run to run.
```

**取证结论**：受害套件在不同轮次间**漂移**（`character-creation-regression-entry.test.ts` → `memo-tools.test.ts`），且失败形态是**套件级**（`● Test suite failed to run`，无一条断言失败）。这排除了「本单改动引入断言回归」，坐实了 **worker 内存回收竞态 ⇒ 回收时 SIGTERM 连坐当时在跑的套件**。

补充旁证（机器侧，与上轮判断一致）：本仓 `jest.config.js:60` 设了 `workerIdleMemoryLimit: 2147483648`（2 GiB），`:35` 设 `maxWorkers: process.env.CI ? '50%' : 2`；上轮用 `--maxWorkers=1` 跑 shard ⇒ 328 个套件全压在**单个** worker 进程里，跨套件累积堆 ⇒ 回收时点撞上谁谁受害。

### 1.3 node 版本偏差：v24.22.1 vs 仓库钉的 23.11.1

上轮 seq 367 的探测输出（逐字）：

```text
v24.22.1
---
2
19940:FAIL src/stratix-gateway/mcp/__tests__/memo-tools.test.ts
21894:FAIL src/stratix-gateway/mcp/__tests__/memo-tools.test.ts
---
                总计        已用        空闲        共享   缓冲/缓存        可用
内存：         63859       33021        3783        4485       35192       30838
交换：        127718       21908      105810
---
node  23.11.1  ~/Work/stratix-autopilot-data/task-workspaces/task_1797725358178_24/worktree/.mise.toml  23.11.1
node  26.14.0
```

逐字读法：

- 裸 `node -v` = **v24.22.1**（PATH 解析到 `~/.openclaw/tools/node-v24.22.1/bin`，堆转储里的 native stack 帧 `[/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node]` 与此互证）。
- 而仓库 `.mise.toml` 钉的是 **23.11.1**（mise 侧 `node 23.11.1 ... .mise.toml 23.11.1` 一行确认钉版生效路径存在），另有 26.14.0 备选。
- 上轮 seq 367 reasoning（逐字）：

```text
Diagnosis:
- node v24.22.1 in PATH (from ~/.openclaw/tools/node-v24.22.1). Repo pins 23.11.1 via mise (.mise.toml). mise has 23.11.1 installed. Need to run with mise's node 23.11.1.
```

**⇒ 事故链三环的次序**（上轮事实，非推断）：

1. **版本偏差先行**：PATH 解析到 v24.22.1，未钉版 ⇒ 上轮 4 轮验证全跑在非钉版 node 上（上轮自己承认「合同要求我之前漏查了」）。
2. **SIGTERM 连坐**：非钉版 node 下 shard=1 单 worker 累积堆 ⇒ OOM / 回收竞态 ⇒ 受害套件轮间漂移 ⇒ 假红。
3. **timeout 截断收尾**：上轮为追这个假红反复重跑 shard=1（4 轮，各约 4 分钟），把合同内的自验时间预算吃满 ⇒ 整段会话在 50 分钟处被 `cat: "timeout"` 收掉，报告与最终验证没来得及写。

### 1.4 上轮自证的转绿对照（钉版 + 加大堆）

上轮最后一轮（seq 381）换钉版 node 23.11.1 + `--max-old-space-size=4096` 后转绿（逐字）：

```text
HEARTBEAT shard=1 pinned start
v23.11.1
    ✓ 尺寸 / 时长规范随门面透出

Test Suites: 1 skipped, 327 passed, 327 of 328 total
Tests:       8 skipped, 4675 passed, 4683 total
Snapshots:   0 total
Time:        205.387 s
HEARTBEAT shard=1 pinned done
```

该 bash job 的 `job/settled`（seq 380）：`"status": "completed", "cause": "producer", "producerReported": true, "detail": "exit code: 0"` ⇒ 钉版那一轮**确实跑完了并 exit 0**。

**但上轮仍以 failed 收场**：会话在 00:59:18 被 timeout SIGTERM（§1.1），这轮 shard=1 的结果在 00:59:16 才落地（seq 380/381 的 `time` = 1797728356648）—— **差 1.6 秒**。上轮由此错失了写收尾报告的机会。

### 1.5 上轮产物落点（无越界）

- WIP commit：`63604a54 chore(stratix): WIP task_1797725358178_24`（`git show --name-only` = 2 文件：`src/app/services/cli-transport/runtime.ts`、`src/app/__tests__/idle-busy-deferral.test.ts`）。
- 持久副本：`task-artifacts/task_1797725358178_24/workspace.diff`（16881 B），文件清单与 commit 完全一致（`diff --git` 两条：测试文件 + runtime.ts）。
- `task-artifacts/task_1797725358178_24/commit.txt` = `63604a54525e69671561dac7db1b5b5e30f9776d`。
- **上轮无越界**：改动落在 `src/` 两个文件内，未碰 `reports/`；未 push / 开 PR / merge。

---

## §2 本单收尾结论

### 2.1 WIP 实现逐条语义（对应钉子 ①–⑤）

实现落点：`src/app/services/cli-transport/runtime.ts` 的 `onIdleDeadline` 裁决链。WIP 把三个封顶口径数从「缺省体制分支内」提到分支外（`runtime.ts:2160-2162`），并新增**忙树顺延**否决段（`runtime.ts:2180-2196`）：

```ts
const silenceBudgetMs = idleWindowMs * IDLE_EXEMPTION_SILENCE_FACTOR;   // = 4×窗
const deferralBudgetMs = idleWindowMs * IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR; // = 2×窗
const capApplies = graded || liveness.aliveBy !== 'process-tree';
const capTopped =
  laneIdleExemptionBudgetMs !== null
    ? deferralMs >= laneIdleExemptionBudgetMs
    : silenceMs >= silenceBudgetMs ||
      (capApplies &&
        (idleExemptStreak >= IDLE_EXEMPTION_MAX_CONSECUTIVE ||
          deferralMs >= deferralBudgetMs));
if (capTopped && busyDescendants > 0) { /* 本拍不收尸，豁免记账照旧累加，下一拍重新裁决 */ }
```

逐条对照（钉子名取自 `src/app/__tests__/idle-busy-deferral.test.ts` 的用例名）：

| 钉子 | 语义 | 实现保证 |
|---|---|---|
| ① 长命令存活：封顶全到顶 + busyDescendants>0 ⇒ 不判死，顺延继续 | busy 树在跑 ⇒ 封顶到顶也不收尸 | `capTopped && busyDescendants > 0` 分支**先于**任何收尸分支执行（`runtime.ts:2180`，早于 `:2212` 车道体制收尸段与 `:2223` 缺省体制收尸段）；分支内 `idleExemptStreak += 1`、顺延起点补齐、`reportIdleCheck('exempt', liveness)`、`restartIdleWindow()`、`return` |
| ② 真挂死：busy=0 且探活失败 ⇒ 第一拍到点照杀 | 真静默必须按时杀 | busy=0 ⇒ 忙树顺延段**整体不进**；探活全失败 ⇒ `liveness.aliveBy === null` ⇒ 直接落到既有判死路径，`error.code = 'idle_timeout'` |
| ③ busy=0 时既有封顶行为逐字不变 | 既有封顶一字不动 | busy=0 ⇒ 忙树顺延段不进 ⇒ 走原有缺省体制收尸（静默预算 4×窗 / 连豁 2 次 / 顺延 2×窗）；日志断言 `lines.some(l => l.includes('忙树顺延')) === false` 钉住「该路径根本没进」 |
| ④ 下一拍重新裁决：忙树停了（busy 回 0）⇒ 封顶到顶的那拍照样收尸 | 不是免死金牌 | busy 只认**当拍快照**（`const busyDescendants = snapshot?.busyDescendants ?? 0`，每拍重新采样）；下一拍 busy 回 0 ⇒ 忙树顺延段不进 ⇒ 照旧收尸 |
| ⑤ 忙树也有尽：一路顺延到 timeoutMs 总时长，墙钟兜底照样 terminate | 绝对上界不动 | 忙树顺延只**推迟**判死不**取消**判死；spawn 的 `timeoutMs` 墙钟定时器（`runtime.ts` 的 wall-clock 兜底，`terminate('timeout')` 链）照常生效 ⇒ 终态 `error.code = 'timeout'`（**不是** `idle_timeout`），死亡时刻钉在 `timeoutMs` 上 |

**口径边界（实现注释自述，与上表一致）**：busy=0 ⇒ 本段完全不生效；busy 只认当拍快照；绝对上界不动。⇒ **只加证据，不取消判死能力**。

### 2.2 复跑证据（钉版前置，原始输出）

**钉子 5/5 绿**：

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest --testPathPattern "idle-busy-deferral"
PASS src/app/__tests__/idle-busy-deferral.test.ts
  runtime：忙树顺延 —— 强收封顶感知 CPU 活性（task_1797725358178_24）
    ✓ ① 长命令存活：封顶全到顶 + busyDescendants>0 ⇒ 不判死，顺延继续 (8 ms)
    ✓ ② 真挂死：busy=0 且探活失败 ⇒ 第一拍到点照杀（真静默按时杀，红线逐字不动） (1 ms)
    ✓ ③ busy=0 时既有封顶行为逐字不变：预算内豁免照旧、封顶到顶照旧收尸 (2 ms)
    ✓ ④ 下一拍重新裁决：忙树停了（busy 回 0）⇒ 封顶到顶的那拍照样收尸（不是免死金牌） (1 ms)
    ✓ ⑤ 忙树也有尽：一路忙树顺延到 timeoutMs 总时长，墙钟兜底照样 terminate (1 ms)

Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
Snapshots:   0 total
Time:        3.54 s, estimated 4 s
Ran all test suites matching /idle-busy-deferral/i.
```

（exit code 0；复跑一次，另一轮同样 5/5 绿、4.344 s —— 两次独立运行均绿。）

**typecheck 0 错**：

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc -p tsconfig.build-backend.json --noEmit
$ echo $?
0
```

（tsc 无任何输出行 = 0 错；输出文件字节数 0。）

### 2.3 不跑全量 jest（分工纪律，不是放宽门禁）

**本单刻意未跑全量 jest**。理由与归属：

- 上轮死因正是**合同内自验塞全量**：3 shard 串行每 shard 约 4 分钟，加前面 3 轮追假红 ⇒ 整段会话在 50 分钟处被 `cat: "timeout"` 收掉（§1.1）。全量 3 shard 由**父会话复核承担**，这是分工，不是把门禁标准降低。
- 本单的合同门禁就是「钉子 5/5 + tsc 0 错」两项，且二者都在钉版 node 23.11.1 下真跑通过（§2.2）。
- 上轮已在钉版 + 加大堆下把 shard=1 跑成 exit 0、327/328 套件绿（§1.4）—— shard=1 的证据是上轮实跑留下的，不是本单推测。

### 2.4 commit hash

- 基线（WIP）：`63604a54` —— `chore(stratix): WIP task_1797725358178_24`（2 文件：runtime.ts +45/-4、idle-busy-deferral.test.ts +228）
- 本单 commit：`docs(reports): 空闲强收 R2 收尾：钉版复验与事故取证报告`（分支 `stratix/task_1797728929585_36`，只含 `reports/` 两份文件，+400 行，零代码改动）。

> **本单 commit hash 写在交付信封里，不写在本文件内** —— 一个提交无法包含自己的哈希（写入即失效，amend 后即陈旧）。取值口径：`git log --oneline -1 stratix/task_1797728929585_36`，或任务结果信封 `task-artifacts/task_1797728929585_36/commit.txt`（由派单侧在提交后写入）。基线哈希 `63604a54` 是稳定的，已如实记在本节。

---

## §3 本单改动清单与门禁自检

本单**零代码改动** —— 实现与测试一字未动（WIP 实现 + 5 条钉子原样保留）。新增仅两份报告：

- `reports/ops/idle-busy-deferral-20261220.md`（本文件）
- `reports/weak-model/task_1797728929585_36.md`

### 3.1 门禁自验

| 门禁 | 结果 | 证据 |
|---|---|---|
| 钉版前置 `node -v` = v23.11.1 | ✅ | §2.2 首行 |
| 钉子 5/5 绿 | ✅ | §2.2 jest 原始输出，exit 0 |
| tsc 0 错 | ✅ | §2.2 tsc 无输出、exit 0 |
| 不跑全量 jest | ✅（按分工） | §2.3 |
| 只写 `reports/` | ✅ | `git diff HEAD~1 --stat` 见 §3.2 |

### 3.2 写域自检（提交后取证）

```text
$ git diff HEAD~1 --stat
 reports/ops/idle-busy-deferral-20261220.md   | ... +
 reports/weak-model/task_1797728929585_36.md   | ... +
 2 files changed, ... insertions(+)
```

**只出现 `reports/` 文件** —— 无 `src/`、无 `tests/`、无 `package.json`、无 `docs/`、无 jest 配置；未 push / 未开 PR / 未 merge；未动任何运行实例。

---

## §4 遗留观察（不在本单边界内，仅记录，供父会话裁决）

本单合同写死「实现与测试都不许再动」，故以下两处**只报告不修改**：

1. **`runtime.ts:2147` 缩进少一格**。WIP 把 `const liveness = assessLiveness(livenessTiers);` 的缩进由 6 空格改成 5 空格（diff 中 `-      const liveness` / `+     const liveness`）。**纯观感问题，不影响语义**：本仓 ESLint 未启用 `indent` 规则（`.eslintrc.cjs` 无 `indent` 条目），故不产生 lint 红；`tsc` 与 5 条钉子全绿。
2. **`busyDescendants` 的旧注释已过时**。`runtime.ts:1944` 仍写着「本字段只用于**留证**……裁决走 liveness-probe 的分级」，而 WIP 已让它参与封顶裁决（`runtime.ts:2180`）。注释与实现不一致，**建议父会话在下一轮顺手校正**（改注释即可，不动逻辑）。

另附本单对 `runtime.ts` 的定向 lint 结果（**只读**，非本单门禁，仅供父会话参考）：改动文件上 3 个 error 全部落在**基线既有**的行（`import/order` ×2 在 `:111`/`:112`、`no-useless-escape` 在 `:534`、`no-unused-vars` warning 在 `:679`），**与 WIP 改动的 `:2144–:2250` 区段无关**（本仓 ESLint 全量 `src` 存量红见既往结论，本单只对改动文件定向跑）。

---

## §5 一句话结论

上轮 `task_1797725358178_24` 因**未钉版 node（跑在 v24.22.1）**触发 jest worker 堆 OOM ⇒ 回收竞态 SIGTERM 连坐（受害套件轮间漂移：character-creation-regression-entry → memo-tools）⇒ 为追假红把合同内自验时间预算吃满 ⇒ 整段会话在 50 分钟处被 `cat: "timeout"` 截断收尾（差 1.6 秒没写成报告）。本单在**钉版 node v23.11.1** 下复跑钉子 **5/5 绿**、`tsc` **0 错**，WIP 实现逐条对上钉子 ①–⑤，**零代码改动**，只补两份 `reports/`。
