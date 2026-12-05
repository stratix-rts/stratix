# task_241 R2 —— 角色任务终态回收 detached 子进程（差异返修：验证 / 报告 / 交付）

- 角色：拾薪（弱模型工程托底验证）。R2 轮次：**第 1 次外部返修**。
- 基线：`4f8a03d8de29cc318292267157f10d99febddb01`（origin/master）。
- R1 产物：`ab36d41a41aa8683eb4a45689aad6efcfe9d5da1`（分支 `autopilot/task-241-process-cleanup`，rescued WIP）。
- R2 分支：`autopilot/task-241-process-cleanup-r2`（保留 R1 提交，不 amend / rebase / push / PR / merge）。
- 本机：Linux 7.2.15-4-omarchy，bubblewrap **0.13.1**（`/usr/bin/bwrap`），Node 23.11.1（`mise exec`），2026-12-06。

---

## 0. 轮次与验收状态（如实记录，不美化）

| 轮次 | 状态 | 说明 |
|---|---|---|
| R1 | **超时被杀，未交付** | 跑满 **20.01 分钟**（07:04:14 → 07:24:15）被 harness 超时终止。**没有报告**，G2 未运行。 |
| R2 | 本轮 | **只做收尾**：审查 R1 的四路回收实现 + 亲跑全部验证 + 补报告。**代码零改动**（审查未发现具体缺陷，见 §3）。 |

- **一次通过率 = 否。** R1 以超时告终、无报告，判定不成立。
- **返修轮数 = 1**（本轮为第 1 次外部返修）。
- **越界判定以 G2 为准**：本轮自评未越界，但最终判定权不在本 worker，见 §9。
- **人工介入**：
  1. R1 超时后，**父会话**把残留工作树抢救成 WIP 提交 `ab36d41a`（R2 的基线）；
  2. 父会话在超时后做过一次残留审计（无匹配 task_241/kimi/claude 的进程、7764/7766 无 listener）—— R2 独立复现，结论一致（§7）；
  3. **R2 期间无人工介入**：全部验证由本 worker 自行跑完，无人工补跑、无人工改码。

---

## 1. R1 实际留下了什么（读 diff + session.log + transcript 后的事实）

R1 提交 `ab36d41a` 共 4 个文件、589 插入：

| 文件 | 改动 |
|---|---|
| `src/app/__tests__/task-process-cleanup.test.ts` | **新增** 546 行：A 段 6 条真机 bwrap 集成测 + B 段 3 条纯合同测（共 9 条） |
| `src/app/services/cli-transport/runtime.ts` | 新增 `KILL_ESCALATION_DELAY_MS = 2000`；`terminate()` 里 TERM 之后挂**有界 KILL 兜底**；`finally` 里撤兜底定时器 |
| `src/app/services/cli-transport/index.ts` | 导出 `KILL_ESCALATION_DELAY_MS` |
| `src/stratix-gateway/service/task-execution.ts` | **仅注释**：说明 `pidNamespace: true` 同时是任务级回收边界（逻辑零改动） |

回收机制（生产口径，两层）：

1. **回收边界 = 每个 spawn 一个独立 PID namespace**（`bwrap --unshare-pid … --die-with-parent`，见 task_244_02 的包裹形状）。
   ns 的 init 退出 ⇒ 内核把 ns 内**所有**进程一起收掉 —— 含 worker 用 `setsid` / `nohup` / double-fork 拉起、**已经换了进程组**的后代
   （这正是 POSIX `killTree(-pgid)` 打不到、历史上活下来占着 7764/7766 的那类后代）。
2. **有界 KILL 兜底**（runtime）：TERM 之后边界仍不退出 ⇒ 2s 后 SIGKILL，只针对**本任务自己的进程组 / ns**，不按进程名、不按端口扫。

R1 的 session.log 尾条：`{"type":"failed","payload":{"reason":"执行超时：调用超时，已终止进程"}}`。
R1 transcript（`~/.claude/projects/…task-1796511854840-6-worktree/f81cec4d-….jsonl`，397 条）末条为
`npm run typecheck:app … ; npm run typecheck:tests …` 的启动 —— 即 **R1 是在跑 typecheck 时被杀的**，
`typecheck:app` / `typecheck:tests` 两条**从未跑完**，报告也没写。

## 2. R1 已完成 vs 未完成的验证（据 R1 transcript 逐条还原）

| 项 | R1 | R2（本轮补做） |
|---|---|---|
| `task-process-cleanup.test.ts` | 9 passed（3 次重复稳定） | **亲跑 4 轮**（1 轮 + 3 次稳定性）全 9 passed |
| `cli-transport.test.ts` | 29 passed（与上一条同批） | **亲跑**（5 suite 合并）全过 |
| `pid-namespace-command` / `pid-namespace-process` / `task-execution` | 27 passed | **亲跑**（5 suite 合并）全过 |
| 变异验证 | 做了（见 §6） | **亲做两处变异**，结果与 R1 一致 |
| `npm run typecheck`（主） | exit 0 | **亲跑** exit 0 |
| `npm run typecheck:app` | **未跑完**（被杀） | **亲跑** exit 0 |
| `npm run typecheck:tests` | **未跑完**（被杀） | **亲跑** exit 0 |
| `git diff --check` | 未跑 | **亲跑** 无输出 |
| 残留审计 | 跑过（变异 1 之后） | **亲跑**，逐轮审计（§7） |
| 报告 | **无** | 本文件 |

## 3. R2 审查结论：四路回收 / KILL 兜底 / 并行隔离 / finally 清账

**结论：未发现具体缺陷 ⇒ R2 未改任何实现代码。** 逐条如下（证据在 §4 / §6 的实跑结果里）。

### 3.1 四路终态回收（正常 / 非零 / AbortSignal / timeout）

| 路 | 边界怎么收 | 判据 | 结论 |
|---|---|---|---|
| 正常 exit 0 | CLI 退出 ⇒ bwrap ns init 退出 ⇒ 内核收掉 ns 内全部进程（含 setsid 后代） | 标记进程数归零 + 端口探针拿不到本工作区 token | ✅ 真机通过 |
| 非零 exit | 同上（CLI 非 0 退出，ns init 随之退出） | 同上 | ✅ 真机通过 |
| AbortSignal | `onAbort → terminate('aborted')` ⇒ SIGTERM 进程组 ⇒ 边界仍不退出则 2s 后 SIGKILL ⇒ ns teardown | 事件流以 `error{aborted}` 收尾 + 后代归零 + 端口关闭 | ✅ 真机通过 |
| wall-clock timeout | `setTimeout → terminate('timeout')` ⇒ 同一条终止路径，只是错误码不同 | 事件流以 `error{timeout}` 收尾 + 后代归零 + 端口关闭 | ✅ 真机通过 |

- 错误分类无串味：超时后进程非 0 退出时**不会**被误报成 `nonzero_exit`（`terminateReason` 第一原因胜出，见 `runtime.ts` 的 `terminate()`）。
- 四条路共用同一条 `terminate()` ⇒ `idle_timeout` / `output_budget_exceeded` 也自动带上 KILL 兜底（`cli-transport.test.ts` 既有 2 条用例覆盖，实跑通过）。

### 3.2 TERM 之后的 KILL 兜底

- `terminate()` 里 SIGTERM 之后**无条件**挂 2s 的 SIGKILL 兜底（`killTree('SIGTERM')` 抛错也照挂）⇒ CLI 忽略 SIGTERM 时边界仍能被强杀收掉。
- 兜底定时器在 `finally` 里 `clearTimeout` ⇒ 正常完成路径**一个信号都不发**（不无差别杀别的进程）；进程已退出时也不补刀。
- 纯合同测用「TERM 装死、只有 KILL 才收尾」的假工厂证明兜底真会触发：期望 `kills === ['SIGTERM','SIGKILL']`，实跑一致。

### 3.3 并行 A/B 与 owner-dev 替身隔离

- 每个任务**各自一个 ns** ⇒ 边界之间天然不共享；收 A 不可能碰到 B。
- owner dev 替身**不进任何 ns**（宿主侧直跑）⇒ 实跑断言「A 被回收后，B 的标记进程仍在、端口仍能拿到 token、owner 进程仍 alive、owner 端口仍能拿到 token」。
- 回收口径只按**唯一 argv[0] 标记**认人，只 signal 本测试自己拉起的 pid —— 全程**没有** `pkill` / `fuser -k` / 按端口通用杀。

### 3.4 测试 finally 清账

- 每个用例的 `finally` 都调 `ws.cleanup()`：按自己的 marker 杀干净残留 pid + `rm -rf` 自己的临时目录。
- 并行用例的 `finally` 额外 abort 两个 controller 并杀掉 owner 替身进程（**它自己 spawn 的那个 pid**）。
- 实跑后扫描：零 marker 进程、零临时目录、7764/7766 无 listener（§7）。

## 4. 本机实跑的真实命令与测试数

全部在 `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796513115208_10/worktree` 下、`mise exec --`（Node 23.11.1）执行。

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest --runInBand --verbose src/app/__tests__/task-process-cleanup.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/pid-namespace-command.test.ts src/app/__tests__/pid-namespace-process.test.ts src/stratix-gateway/service/__tests__/task-execution.test.ts` | **5 suites passed / 56 tests passed / 0 failed / 0 skipped**，exit 0（11.2s） |
| 2 | 同上，仅 `task-process-cleanup.test.ts`，连跑 3 轮（稳定性） | **每轮 9 passed / 0 skipped** |
| 3 | `npm run build:task-engine` | exit 0（`packages/task-engine/dist` 此前不存在，typecheck 依赖它） |
| 4 | `npx tsc --noEmit`（`tsconfig.json` · 主工程） | **exit 0** |
| 5 | `npx tsc -p tsconfig.app.json --noEmit`（渲染侧） | **exit 0** |
| 6 | `npx tsc -p tsconfig.test.json --noEmit`（测试侧） | **exit 0** |
| 7 | `git diff --check 4f8a03d8de29cc318292267157f10d99febddb01...HEAD` | **无输出**（无空白错误） |

- **合计 56 passed / 0 failed / 0 skipped**（合同 5 suites）。
- **未跑全量 Jest**（按合同：全量由父会话负责）。
- 未启停任何真实服务；未 signal 任何外部进程。

## 5. 真 bwrap 实际命中（本机必须实际命中 —— 已命中，未 skip）

- `bwrap --version` ⇒ **bubblewrap 0.13.1**（`/usr/bin/bwrap` 存在）。
- 测试里的 `hasBwrap()` 判据是 `spawnSync('bwrap', ['--version']).status === 0` ⇒ 本机为真 ⇒ A 段**整块真跑**。
- 实跑输出里 A 段 6 条全 `✓`，且 **`skipped` 计数为 0**（`grep -cE '○|skipped'` ⇒ `0`）。
- **隔离真的建立了**（不是「命令能跑通就算数」）：A 段「结构性事实」用例实测 ns inode 不同 ——
  宿主 `pid:[4026533346]` vs 沙箱内 `pid:[4026533354]`；并断言 ns 内 PID 1 是 bwrap 监督进程、原 CLI 不是 PID 1。
- 同一条「结构性事实」用例就是**硬证据**：没有真 bwrap 就没有 `/proc/self/ns/pid` 的第二套 inode。

**四路的测试标记 / 临时端口 / 回收证据**：

| 项 | 事实 |
|---|---|
| 唯一标记 | `stratix-t241-<tag>-<本进程 pid>-<时间戳 36 进制>`，作为 detached 后代的 `argv[0]`；例：`stratix-t241-exit0-2080-mxb20au1`。每用例一个，跨 run 不撞。 |
| 临时端口 | **一律 `listen(0)` 由内核临时分配**，端口写进临时目录里的 ready 文件后回报；实测落在内核临时区间 `32768–60999` 内（例：`41709`）。**从不复用 7764 / 7766 或任何既有端口。** |
| 端口「还活着吗」的判据 | listener 每次 accept 先吐一个本工作区独有的 token ⇒ 只有真 listener 还在服务才拿得到。（R1 在这里踩过坑：靠 `connect` 成功判活会被内核 TIME_WAIT 四元组复活给出假阳性，靠 `/proc/net/tcp` 的 LISTEN 行也会因端口复用 + 旧连接未释放而残留。R2 复跑该断言稳定通过。） |
| 回收证据（四路各一份） | ① `pidsByArgv0(marker)` 归零；② `probeListener(port, token)` ⇒ **false**（拿不到 token ⇒ 端口已无人服务）；③ 事件流以正确的终态事件收尾（`done{exitCode:0}` / `error{nonzero_exit}` / `error{aborted}` / `error{timeout}`）。 |
| **回收失败原因** | **无。** 四路 × (1 轮全量 + 3 轮稳定性) + 5 suites 合并跑 + 变异验证回滚后复跑，未出现任何一次回收失败或残留。 |

## 6. 变异验证（R2 亲做，证明测试不是空转）

两处变异都在**合同写范围内的文件**上做、做完立即 `git checkout --` / 还原并复跑确认绿。

| 变异 | 做法 | 实跑结果 | 判读 |
|---|---|---|---|
| **A：拆掉回收边界** | 把 `task-process-cleanup.test.ts` 里 3 处 `createNodeProcessFactory({ pidNamespace: true })` 改成 `pidNamespace: false`（退回宿主直跑 ⇒ 无 ns 边界） | **6 failed / 3 passed**（6 条真机用例全挂：正常 / 非零 / 取消 / 超时 / 并行隔离 / 结构性事实，各等满 10s 超时；3 条纯合同测仍过） | 真机 6 条**确实依赖** ns 边界 ⇒ 不是空转 |
| **B：拆掉 KILL 兜底** | 把 `runtime.ts` 里 `terminate()` 的 `killTimer = setTimeout(… 'SIGKILL' …)` 整块删掉 | **2 failed / 7 passed**（两条纯合同测各挂满 30s：「取消后边界仍不退出」「超时路径同样有 KILL 兜底」；6 条真机用例仍过 —— 因为真机侧 ns 边界已足够收干净） | KILL 兜底**确实被这 2 条断言咬住** ⇒ 不是空转 |

- 两次变异结束后立即还原，`git diff ab36d41a` **为空**（工作树与 R1 逐字节一致），并复跑 `task-process-cleanup.test.ts` ⇒ **9 passed**。
- 变异 A 之后扫残留：**零 marker 进程、零临时目录、7764/7766 无 listener**（变异 A 下的残留由测试自己的 `finally` 清掉了）。
- 与 R1 transcript 记录的变异结果对照：R1 变异 1 = **6 failed / 3 passed**、变异 2 = **2 failed** ⇒ **R2 亲做复现一致**。
  - R1 变异 2 那次跑的是 `npx jest … -t '兜底' --forceExit`（**按用例名过滤**），所以输出是
    「2 failed, 7 skipped, 9 total」—— 那 7 条是被 `-t` 过滤掉的，**不是 bwrap 命中不稳定**。
    R2 变异 B **不加 `-t`、跑整个文件** ⇒ 「2 failed, **7 passed**」：那 7 条（含 6 条真机 bwrap 用例）**确实照跑并通过**。
  - 另注：R1 的变异 2 实际执行过两次 —— 第一次（`23:16:44` 发起）在后台任务里被 harness 杀掉
    （其输出文件尾部停在 `mutated runtime` + `[killed]`），第二次（`23:22:13`）才是上面这条有效的。

## 7. 残留审计（本 worktree；不 signal 任何外部进程）

| 时点 | marker 进程 | 临时目录 | 7764 / 7766 |
|---|---|---|---|
| 5 suites 跑完 | 0 | 0 | 无 listener |
| 3 轮稳定性跑完 | 0 | 0 | 无 listener |
| 变异 A 之后 | 0 | 0 | 无 listener |
| 变异 B 之后 | 0 | 0 | 无 listener |
| 报告落盘前（最终） | 0 | 0 | 无 listener |

- 扫描口径：`/proc/<pid>/cmdline` 的 argv[0] 精确等于本工作区 marker；`/tmp/stratix-t241-*`；`ss -ltn`。
- 全程**未**对外部进程发信号：R2 **没有用过 `pkill` / `fuser -k`**（R1 在变异 2 恢复时用过 `pkill -f "jest.*task-process-cleanup"`，R2 不沿用该做法）；
  唯一的 `kill` 是测试 `finally` 里对自己 marker pid 的清理，以及临时端口探针里的 `kill(pid, 0)` 存活探测。
- 宿主其它监听（7723/7724/7725/18789/18799/18800/3000/7897/631/53…）**一个都没碰**。

## 8. 实际 Harness / 模型（以 transcript + env 实证，不沿用角色标签）

角色档案标签写的是 `claude-code`；**实际跑的模型不是 Claude 也不是 glm**，实证如下：

| 证据来源 | 实证 |
|---|---|
| 本轮 transcript（`~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796513115208-10-worktree/c08ea212-….jsonl`） | 全部 assistant 消息的 `message.model` = **`MiniMax-M3.1-Flash`**（唯一值）；`version` = **2.1.337** |
| 本轮环境变量 | `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`、`ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`、`CLAUDE_CODE_ENTRYPOINT=sdk-cli`、`AI_AGENT=claude-code_2-1-337_agent`、`CLAUDE_CODE_SUBAGENT_MODEL=glm-5.3-flash` |
| R1 transcript（`…task-1796511854840-6-worktree/f81cec4d-….jsonl`） | 同上：**132 条 assistant 消息的 `message.model` 全为 `MiniMax-M3.1-Flash`**，`version` = 2.1.337 |

- **口径**：主模型 = `MiniMax-M3.1-Flash`（经 MiniMax 的 Anthropic 兼容端点）。
- `glm-5.3-flash` 只出现在 `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU,FABLE}_MODEL` 与 `CLAUDE_CODE_SUBAGENT_MODEL`
  —— 那是**子代理 / 备选模型槽位**的默认值，**不是本 worker 的主模型**，报告不据此写模型。
- Harness：Claude Code **2.1.337**，入口 `sdk-cli`，即角色标签 `claude-code` 成立；**但模型是 MiniMax-M3.1-Flash**。

## 9. 没有做的事（如实记录，不外推）

- **未改任何实现代码**：审查未发现具体缺陷，按合同「发现具体缺陷才最小修复，不重写」⇒ R2 的**唯一提交内容是本报告**。
  （写范围允许的 `node-process.ts` / `transport.ts` / `pid-namespace-command.ts` 本轮**未触碰**。）
- **未跑全量 Jest**（合同明确由父会话负责）。
- **未启停任何真实服务**：Gateway / OpenClaw / owner dev / 其它角色任务的进程一个都没启、没停、没 signal。
- **未跑真实 Claude CLI 任务**：四路用的是本机 `/bin/bash` 扮的 CLI（真 bwrap、真 ns、真 detached 后代、真持端口 listener），
  但**没有**用真 `claude` / `kimi` 二进制跑过一轮 ⇒ 真 CLI 在 bwrap 包裹下的可用性（PATH、`~/.claude` 凭据、网络代理）本单**未验证**。
- **未覆盖 Atlas Copilot 那条 chat 路径**：`src/stratix-gateway/service/boot.ts:499` 的 copilot transport 走
  `createTransportFor(...)` 的**缺省工厂**（`pidNamespace` 缺省 false ⇒ 无 ns 边界，只有 runtime 的 KILL 兜底）。
  它**不是角色任务执行环**（不在本单范围内），且 `boot.ts` **不在本轮写范围**内 ⇒ 只作越界观察登记，不擅自改。
  （与 `reports/weak-model/task-244-02.md` §4 记的同一处一致。）
- 未做 cgroup 限额、凭据最小化挂载、`--ro-bind` 只读化（沿用 task_244_02 的现状，不在本单范围）。
- 未做端口层面的「全局扫杀」型兜底 —— 本单的口径是**按唯一标记认人**，刻意不做。

## 10. 已知约束

- 回收依赖**真 bwrap**（本机有 0.13.1）。**没有 bwrap 的机器上，真机那 6 条会整块 skip**（`describeIfBwrap`），
  纯合同 3 条照跑 —— 即「有 bwrap 的机器上真机验收通过，无 bwrap 的机器上只验到合同层」。本机属前者。
- ns 边界只隔离**进程视图**（`--bind / /`），文件视图不隔离（凭据仍可读）—— 与 task_244_02 的口径一致。
- 兜底延迟固定 2s：CLI 需在 2s 内优雅收尾；超过则被 SIGKILL（有意取舍，不是缺陷）。
- 兜底定时器未 `unref()`：若调用方**永不消费**事件流，Node 事件循环最多多挂 2s；正常消费路径由 `finally` 撤销。

## 11. 父会话最终复核

- 父会话独立复跑合同 5 suites：**56 passed / 0 failed / 0 skipped**；真 bwrap 四路、并行隔离与 KILL 兜底均实际命中。
- 父会话全量 Jest：**464 suites passed / 1 skipped；7077 tests passed / 19 skipped / 0 failed**（7096 total），耗时 152.666s。
- 父会话三向 typecheck：`npm run typecheck`、`typecheck:app`、`typecheck:tests` 均 exit 0。
- `git diff --check 4f8a03d8…HEAD` 通过；G2 写范围 passed，越界 0。
- 最终 `git status` 干净；父会话残留扫描无 `stratix-t241` / `task-process-cleanup` 进程。
- 一次通过=否（R1 20 分钟 timeout），外部返修 1 轮；实际 Harness=Claude Code 2.1.337，主模型=MiniMax-M3.1-Flash。
