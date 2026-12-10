# B06a · OpenClaw 通道改走嵌入式 `openclaw agent exec`（收尾报告）

> SAC 批次 1 · 切片 B06a ｜ 分支 `autopilot/sac-b6-openclaw-exec`（基线 origin/master `a950f387`）｜ worktree `/home/hotjp/Work/stratix-sac-b6`
> 被测提交：`3e31140c`（代码与门禁脚本的最后一个提交；本报告在它之后单独提交）
> 收尾时间：2026-12-10 05:01–05:50（Asia/Shanghai）｜ 上游：OpenClaw `2026.12.1`（只读核对包内源码与文档，没有起过任何 `openclaw agent`）

## 0. 结论

1. **开关缺省关，行为不变。** 网关路径的 argv、`prepare`、解析器、`chat.abort` 中止钩子逐项不变；现有测试一条没删、没 skip、没放宽，快照没动（cli-transport 17 套 579 条全绿，`Snapshots: 0 total`）。
2. **开关开（`STRATIX_OPENCLAW_EXEC=1`）走 `openclaw agent exec`。** exec 形态的 argv、`--config-override` 的内容、`--cwd` 同源、`TMPDIR`、`--json` 信封（usage / costUsd / error / 退出码 2）、不调用 `chat.abort` 都有断言（新测试文件 62 条 + service 侧 13 条）。
3. **五条门禁在 `3e31140c` 上全绿**：typecheck ×3 = 0；eslint = 0；定向 jest 579 / 230 / 31 条全过；全量 jest 547 套 9079 条 0 失败（19 条 skipped 都不来自本分支改动的文件，见 §5 门禁 4 的注）；`diff --check` = 0。
4. **真机门禁没有跑**（合同规定交父会话）。门禁脚本只在演练模式（桩 openclaw，不起任何 agent）下验证过：四项全过、退出码 0。真机上四项的结果**现在未知**。

## 1. 谁做了什么

前三任因额度 / 超时中断。本次收尾**没有改任何 TS 代码** —— 逐条核对后认为前任的实现符合合同，按要求没有重写。

| 提交 | 作者 | 内容 |
| --- | --- | --- |
| `e5da45bb` | 前任 | cli-transport：openclaw 嵌入式 exec 形态（adapter 开关 `exec` / `tmpDir`，缺省关）；runtime 带用量到 `done` + `parseExitCode` 钩子；`TransportEvent` 追加可选 `usage` / `costUsd`；新测试文件 |
| `58cf4ba1` | 前任 | service 侧开关 `STRATIX_OPENCLAW_EXEC`（解析 + `tmpDir = <数据目录>/tmp`）与接线测试 |
| `4cdcfe2e` | 父会话 | 门禁脚本 `scripts/sac-openclaw-exec-gate.sh` 的 WIP 快照（未经检查） |
| `3e31140c` | 本次收尾 | 门禁脚本：修正 bwrap 监视者的选取（§4）。演练从「① FAIL」变成四项全过 |
| （本提交） | 本次收尾 | 这份报告 |

本次收尾的四步：① 看全貌；② 五条门禁先在 `4cdcfe2e` 上跑了一遍（全绿，没有红的要修），脚本修完后在 `3e31140c` 上又完整跑了一遍（§5）；③ 对照合同「要做」1–6 与「验收」逐条核对（§3），只发现门禁脚本的一处判定错误；④ 写本报告。

## 2. 改了什么（文件清单）

`git diff --stat origin/master..HEAD`（不含本报告）：7 个文件，+3398 / −17。

| 文件 | 增 / 删 | 内容 |
| --- | --- | --- |
| `src/app/services/cli-transport/adapters/openclaw.ts` | +265 / −2 | exec 形态的全部拼法与解析（纯函数）：`buildOpenclawExecArgs`、`openclawExecConfigOverride`、`parseOpenclawExecOutput`、`openclawExecExitEvent`、`prepareOpenclawExec`；`OpenclawAdapterOptions` 追加 `exec` / `tmpDir` |
| `src/app/services/cli-transport/runtime.ts` | +79 / −2 | 拼参用的 `cwd` 回填成子进程实际拿到的那一个（`--cwd` 同源）；用量带到 `done` + 一行日志；失败诊断之后、`nonzero_exit` 之前调 `parseExitCode` |
| `src/app/services/cli-transport/transport.ts` | +54 / −5 | `TransportUsage`（`:255`）、`TransportUsageFields`（`:272`）；`TransportEvent`（`:280`）的 message / done / error 追加可选 `usage` / `costUsd`；`CliAdapter.parseExitCode?`（`:659`） |
| `src/stratix-gateway/service/task-execution.ts` | +70 / −5 | `OPENCLAW_EXEC_ENV_VAR`（`:196`）、`parseOpenclawExecSwitch`（`:210`）、`resolveServiceAdapterOptions`（`:238`）里开关 ⇒ `exec: true` + `tmpDir`（`:290`） |
| `src/app/__tests__/cli-transport-openclaw-exec.test.ts` | +1213 / −0 | 新文件，62 条 |
| `src/stratix-gateway/service/__tests__/task-execution-adapter-options.test.ts` | +177 / −3 | 追加 13 条（3 个 describe）；删掉的 3 行是文件头注释，没有删任何用例 |
| `scripts/sac-openclaw-exec-gate.sh` | +1540 / −0 | 新文件：真机门禁脚本 |

开关打开后 service 实际 spawn 的形状（bwrap 包裹不变，`pid-namespace-command.ts` / `node-process.ts` 没动）：

```text
openclaw agent exec [--cwd <派单 cwd>] [--model <角色模型>] --config-override '<json>' --json -- <prompt>
```

`<json>` 是导出的常量函数 `openclawExecConfigOverride()`（`adapters/openclaw.ts:301`）序列化的结果，每次调用给一份新对象。
> ⚠️ **下面这份 JSON 是 B06a 交付时的样子（19 项 deny），已被 wave-a 评审收修更新为 42 项** —— 现行清单见文末 §11，以 `OPENCLAW_EXEC_DENIED_TOOLS` 为准：

```json
{"tools":{"profile":"coding","deny":["message","group:messaging","sessions_send","conversations_send","sessions_spawn","sessions_yield","subagents","sessions_list","sessions_history","sessions_search","gateway","openclaw","plugins","cron","automations","nodes","computer","group:ui","process"],"elevated":{"enabled":false}},"agents":{"defaults":{"skills":[]}}}
```

`--cwd` 与派单 cwd 同源：runtime 只解析一次子进程的工作目录（`runtime.ts:231`），同一个值既传给工厂（`node-process.ts:112` 的取值）也回填进拼参用的那份（`runtime.ts:236`）。`TMPDIR` 在 `prepareOpenclawExec` 里钉成 `tmpDir`（`adapters/openclaw.ts:475`），逐次 env 里最高优先，赢过 `STRATIX_CLI_ENV` 与宿主的 `TMPDIR`；上游每次在它下面 `mkdtemp` 临时状态目录，所以 prepare 先 `mkdir -p`。

## 3. 与 SPEC 的偏差、对合同的纠正

| # | SPEC 写的 | 实际 / 取舍 | 依据 |
| --- | --- | --- | --- |
| 1 | 「要做」2 与 S00 §3.8：`--message <prompt>` | **prompt 走位置参数：`--json -- <prompt>`。** `agent exec` 没有 `--message` 旗标（那是网关路径 `openclaw agent` 的）；`--` 是 commander 的字面量分隔符，以 `-` 开头的合同不会被当成旗标 | 上游包内 `docs/cli/agent.md:367-383`（`[message]` 是 positional prompt text，另有 `--message-file <path>`）；`dist/register.agent-turn-D0kkz2yb.mjs` 里 `.command("exec [message]")` 起、`--message-file` / `--cwd` / `--config-override` / `--model` / `--json` 逐个 `.option(...)`，中间没有 `--message` |
| 2 | 写范围与验收命令里的 `src/stratix-gateway/service/cli-transport/**` | **这个路径不存在**（origin/master 上 0 个文件）。实际在 `src/app/services/cli-transport/**`，测试在 `src/app/__tests__/cli-transport*.test.ts`（S00 文件头已注明） | `npx jest src/stratix-gateway/service/cli-transport --runInBand` 实跑：`Pattern: src/stratix-gateway/service/cli-transport - 0 matches`，`No tests found, exiting with code 1`。等价命令是 `npx jest src/app/__tests__/cli-transport --runInBand` |
| 3 | 「`TransportEvent` 加可选 usage 字段。定义在哪就改哪，报告里写 file:line」 | 定义在 **`src/app/services/cli-transport/transport.ts:280`**，不在 `packages/task-engine/src/types.ts` ⇒ 共享文件一个没动 | — |
| 4 | `adapters/openclaw.ts:175`、`:199`、`:399-412` | 与 origin/master **对得上**（路径前缀按第 2 条换）。HEAD 上 adapter 文件头变长，对应位置整体下移：`:175` → `:192`，`:199` → `:216`，「不挂 stop 钩子」的分支 `:396-413` → `:657-674` | `git show origin/master:src/app/services/cli-transport/adapters/openclaw.ts` |
| 5 | `node-process.ts:112`、`:116`；`task-execution.ts:143-148` | 都对得上。`task-execution.ts:143-148` 是「进程回收边界」那段注释；`killTree` 本体在 `node-process.ts:160`，终止路径在 `runtime.ts:326`（TERM + 有界 KILL） | — |
| 6 | 「值为 `1` 才开」，没说别的取值怎么办 | 其它取值 ⇒ 一条告警（含变量名与规则、不回显取值）+ **按关处理**，与同一个函数里 `STRATIX_DSH_RUNNER` 非法取值的既有口径一致 | `task-execution.ts:281-291` |
| 7 | 没提 exec 续接不了会话 | exec 没有 `--session-id`，一轮一会话：`prepare` 遇到非空 `sessionId` 直接失败（`spawn_failed`），不静默换成一轮新会话；不上送 `session` 事件，`done.sessionId` 恒为 `null`。与 task-service 现有口径一致：常规任务本来就是 `sessionId: null`（`task-service.ts:3271-3274`），续发拿不到会话 id 时走「重讲一遍」（`:1388`） | `adapters/openclaw.ts:455-478` |
| 8 | 「退出码 2 的映射，照现有退出码映射的写法」 | 照 `src/app/services/agent-detector.ts:474` 的 `customOutcomeStatus`：逐个退出码一行判断，认不出的交回 `null`。经新的可选钩子 `CliAdapter.parseExitCode` 接入；没提供钩子的 adapter 行为逐字不变 | `adapters/openclaw.ts:436`、`runtime.ts:621`、`:924` |

## 4. 门禁脚本：修了什么

父会话快照里的 `assess()` 把「离探针 sleep 最近的那一个 argv 带 `stratix-pid-guard` 的进程」当成 bwrap 监视者。bwrap 0.13.1 实际有**两个相邻的**这样的进程：

```text
sleep ← sh ← openclaw agent exec ← openclaw agent exec ← bwrap init（ns 内 PID 1） ← bwrap 监视者（宿主 ns，被 spawn 的进程 = 进程组组长） ← service ← 启动器
```

离 sleep 近的那个是 ns init，不是监视者。演练里祖先链本身是对的，但第 ① 项恒判 FAIL，连带四条判断全错。改成「相邻一串里最靠上的那个」之后四项全过。其余部分没有改。

演练（`--rehearse`：PATH 上只有桩，不起任何真 openclaw agent）实跑的真实输出如下（贴三次；另有修完之后、提交之前在工作区脚本上跑的一次，同样四项全过，没贴）。stdout 表格的单元格脚本自己截到 300 字符（`clip(item["value"], 300)`），下面的 `…` 都是脚本截的；生成的报告文件里是全文。

修之前（被测提交 `4cdcfe2e`，脚本改动还在工作区；生成时间 05:11:18，用时 35 秒；退出码不是 0 所以临时现场保留并打印了路径）：

```text
| # | 门禁项 | 结果 | 实测值 |
| --- | --- | --- | --- |
| 1 | shell 祖先链在 bwrap 内 | ❌ FAIL | 探针 A：bwrap 监视者的直接子进程不是这个 ns 的 init（NSpid 第二层不是 1）；探针 A：bwrap 监视者不在宿主 ns；探针 A：service 进程（host pid 3436146，bwrap）不在门禁启动器的进程组里；探针 A：bwrap 监视者不是本门禁拉起的服务实例的后代；探针 B：bwrap 监视者的直接子进程不是这个 ns 的 init（NSpid 第二层不是 1）；探针 B：bwrap 监视者不在宿主 ns；探针 B：service 进程（host pid 3436267，bwrap）不在门禁启动器的进程组里；探针 B：bwrap 监视者不是本门禁拉起… |
| 2 | killTree 后残留进程数 | ✅ PASS | 0（取消前归属进程 7 个：ns 成员 6 个 + bwrap 监视者；setsid 过的后代 1 个；清零后 10 秒窗口内全量扫描 92 次，无反弹） |
| 3 | 取消后收干净的时延 | ✅ PASS | 26 ms（上限 3000 ms） |
| 4 | usage 非空 | ✅ PASS | openclaw 用量 input=1234 output=56 total=1290 costUsd=0 |
[gate] 结论：有未过项（退出码 1）；报告：/home/hotjp/.openclaw/workspace/tmp/sac/b6-verify/rehearse-report.md（演练 · 不是门禁结果）
```

修之后（被测提交 `3e31140c`；生成时间 2026-12-10 05:26:00，用时 24 秒）：

```text
| # | 门禁项 | 结果 | 实测值 |
| --- | --- | --- | --- |
| 1 | shell 祖先链在 bwrap 内 | ✅ PASS | 探针 A：sleep(3443029→11) ← sh(3443027→9) ← openclaw agent exec(3443026→8) ← openclaw agent exec(3443020→2) ← bwrap init(3443019→1) ← bwrap(3443018→-) ← service(3442798→-) ← 门禁(3442787→-)；探针 B：sleep(3443199→12) ← sh(3443196→9) ← openclaw agent exec(3443195→8) ← openclaw agent exec(3443189→2) ← bwrap i… |
| 2 | killTree 后残留进程数 | ✅ PASS | 0（取消前归属进程 7 个：ns 成员 6 个 + bwrap 监视者；setsid 过的后代 1 个；清零后 10 秒窗口内全量扫描 92 次，无反弹） |
| 3 | 取消后收干净的时延 | ✅ PASS | 27 ms（上限 3000 ms） |
| 4 | usage 非空 | ✅ PASS | openclaw 用量 input=1234 output=56 total=1290 costUsd=0 |
[gate] 结论：四项全过（退出码 0）；报告：/home/hotjp/.openclaw/workspace/tmp/sac/b6-verify/rehearse-report-final.md（演练 · 不是门禁结果）
```

「没跑起来」那条路也走过一次（`--rehearse --skip-build --port 7723`，生成时间 05:32:13）：四项标「— 未测」，`[gate] 没跑完：HTTP 端口 7723 是保留端口（7723 那个实例 / 开发缺省），换一个`，退出码 2，临时目录保留并打印路径（已人工删除，没有残留进程）。

演练里的用量数字（1234 / 56 / 1290）是桩写死的，只说明链路通，**不是**真机读数。

## 5. 五条门禁的输出尾部

全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh <命令>` 串行，Node `v23.11.1`，跑在 `3e31140c`（`autopilot/sac-b6-openclaw-exec`）上，2026-12-10 05:23:48–05:25:35（随后到 05:26:00 是 §4 的演练）。跑之前之后 `git status --short` 都是空的（没有写快照、没有留下构建产物）。完整日志在 `/home/hotjp/.openclaw/workspace/tmp/sac/b6-verify/final-*.log`（仓库外）。

**门禁 1** `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`（三条分别跑，尾部相同）：

```text
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b6/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
[cpu-lock] 结束 exit=0：npm run typecheck
exit=0
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b6/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
[cpu-lock] 结束 exit=0：npm run typecheck:app
exit=0
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b6/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
[cpu-lock] 结束 exit=0：npm run typecheck:tests
exit=0
```

**门禁 2** `npx eslint <改动的 4 个源码文件>`（没有列测试文件）：

```text
[cpu-lock] 开始：npx eslint src/app/services/cli-transport/adapters/openclaw.ts src/app/services/cli-transport/runtime.ts src/app/services/cli-transport/transport.ts src/stratix-gateway/service/task-execution.ts
[cpu-lock] 结束 exit=0：npx eslint src/app/services/cli-transport/adapters/openclaw.ts src/app/services/cli-transport/runtime.ts src/app/services/cli-transport/transport.ts src/stratix-gateway/service/task-execution.ts
exit=0
```

（中间没有任何告警输出。）

**门禁 3a** 定向：`npx jest src/app/__tests__/cli-transport --runInBand --ci`（SPEC 点名的路径不存在，见 §3 第 2 条；`--ci` 禁止写快照）：

```text
Test Suites: 17 passed, 17 total
Tests:       579 passed, 579 total
Snapshots:   0 total
Time:        15.623 s
Ran all test suites matching /src\/app\/__tests__\/cli-transport/i.
[cpu-lock] 结束 exit=0：npx jest src/app/__tests__/cli-transport --runInBand --ci
exit=0
```

**门禁 3b** 定向：`npx jest src/stratix-gateway/service --runInBand`：

```text
Test Suites: 28 passed, 28 total
Tests:       230 passed, 230 total
Snapshots:   0 total
Time:        6.945 s, estimated 7 s
Ran all test suites matching /src\/stratix-gateway\/service/i.
[cpu-lock] 结束 exit=0：npx jest src/stratix-gateway/service --runInBand
exit=0
```

**门禁 3c** `npx jest src/architecture --runInBand`：

```text
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.671 s
Ran all test suites matching /src\/architecture/i.
[cpu-lock] 结束 exit=0：npx jest src/architecture --runInBand
exit=0
```

**门禁 4** 全量 `npx jest --maxWorkers=4`：

```text
Test Suites: 1 skipped, 547 passed, 547 of 548 total
Tests:       19 skipped, 9079 passed, 9098 total
Snapshots:   0 total
Time:        39.461 s, estimated 62 s
Ran all test suites.
[cpu-lock] 结束 exit=0：npx jest --maxWorkers=4
exit=0
```

（同一命令 05:09 在 `4cdcfe2e` 上跑过一遍，套数 / 条数 / skipped 完全相同，`Time: 67.963 s`。）

关于 19 条 skipped：日志里逐条印出的 13 条在 `tests/stratix-agent/SkillExecutors.test.ts`（4）、`tests/asset-pipeline/lpc-assets-pipeline.test.ts`（7）、`tests/agent-platform/workflow/WorkflowStore.test.ts`（1）、`tests/stratix-orchestration/AgentMessageRouter.test.ts`（1），本分支没碰这些文件；剩下 6 条日志里没有逐条印出，归属没有核实（推测在整套 skipped 的那个 suite 里）。本分支改动的两个测试文件定向跑是 579 条与 230 条全过、0 skipped。origin/master 的全量没有单独跑（不切分支），所以「这 19 条不来自本分支」是由此推出来的，不是量出来的。

**门禁 5** `git -C /home/hotjp/Work/stratix-sac-b6 diff --check origin/master..HEAD`：

```text
exit=0
```

（无输出。本报告提交之后会对最终提交再跑一次，结果写在最终回复里。）

**验收点名的脚本检查**：

```text
$ bash -n scripts/sac-openclaw-exec-gate.sh ; echo exit=$?
exit=0
$ bash scripts/sac-openclaw-exec-gate.sh --help ; echo exit=$?
SAC B06a 真机门禁：openclaw 嵌入式 exec 形态（STRATIX_OPENCLAW_EXEC=1）

用法：bash scripts/sac-openclaw-exec-gate.sh [选项]
…（帮助文本共 32 行：做什么、退出码、耗时、9 个选项、2 个环境变量）
exit=0
```

## 6. 对照「要做」1–6 与「验收」

| 条目 | 状态 | 落点 / 证据 |
| --- | --- | --- |
| 要做 1 开关，值为 `1` 才开，缺省行为不变 | ✅ | `task-execution.ts:196-291`；测试「开关关（缺省）：网关路径与改动前逐项相同」7 条 + service 侧 13 条 |
| 要做 2 exec 形态 | ✅（prompt 传法见 §3 第 1 条） | argv `adapters/openclaw.ts:326`；不挂 stop 钩子 `:657`；override 常量函数 `:301`（19 项 deny、顺序即合同顺序，单测逐项对照）；`--cwd` 同源 `runtime.ts:231-236`；`TMPDIR` `adapters/openclaw.ts:455-478`；bwrap 参数没动 |
| 要做 3 `--json` 信封 | ✅ | `parseOpenclawExecUsage` `:351`（三个计数齐全才带 `usage`，`costUsd` 独立判断）；`parseOpenclawExecOutput` `:388`（`final` ⇒ message；`error: {message, kind}` ⇒ error，限流语境照旧 `rate_limited`，`kind` / `status` 是 `timeout` ⇒ 码 `timeout`）；退出码 2 ⇒ `error{timeout}` `:436` |
| 要做 4 终止走现有 killTree，开关开时不调 `chat.abort` | ✅ | killTree 路径没改；exec 形态不挂中止钩子（`adapters/openclaw.ts:657`）。测试「取消：只杀树，不拉第二条（chat.abort）命令」「超时：同样只杀树…」「② 取消：只杀这一棵树…，没有第二条命令」 |
| 要做 5 真机门禁脚本 | 脚本已交；真机没跑 | `scripts/sac-openclaw-exec-gate.sh`；`bash -n` 过；`--help` 32 行；演练四项全过（§4） |
| 要做 6 测试 | ✅ | 新文件 62 条：argv 5、override 4、信封解析 16、退出码 2 ⇒ 超时 4、开关关对照 7、runtime（内存替身）15、`parseExitCode` 契约 8、runtime（真进程，盘上的假 openclaw）3 |
| 验收 开关关：定向全绿，快照无变化 | ✅ | 17 套 579 条，`Snapshots: 0 total`；改动清单里没有任何 `__snapshots__` |
| 验收 开关开：三类断言齐 | ✅ | argv（exec 形态 / override 内容 / cwd / TMPDIR）、信封解析、开关关时逐项对照 |
| 验收 定向 `npx jest src/stratix-gateway/service --runInBand`；行为改动 ⇒ 全量 | ✅ | 28 套 230 条；全量 547 套 9079 条 0 失败（§5） |
| 验收 脚本存在、`bash -n` 过、`--help` 可读 | ✅ | §5 末尾 |

## 7. 共享文件

**一个都没动。** `git diff --name-only origin/master..HEAD` 里没有 `packages/task-engine/src/types.ts`、`src/stratix-gateway/mcp/**`、`docs/MCP-SPEC.md`；也没有碰禁改的 `src/app/services/task-service.ts`、`src/core/**`、`docs/rubric/**`。没有 push、没有 PR、没有 amend。

## 8. 门禁脚本怎么跑

```bash
cd /home/hotjp/Work/stratix-sac-b6                                   # 脚本按自身位置定位仓库根，在哪个目录跑都行
SAC_CPU_LOCK=/home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  bash scripts/sac-openclaw-exec-gate.sh                             # 真机：通常 2–5 分钟
echo $?                                                              # 0 = 四项全过；1 = 有未过项；2 = 门禁没跑起来
```

- **必须在 agent 会话之外跑**：从 agent exec 里起 `openclaw agent` 会被网关拒。脚本自己不绕过这件事 —— 它只让被测服务按正常派单链路起 worker。
- 前置：Linux + `/proc`、`bwrap`、`git`、`python3` ≥ 3.8、node ≥ 20（仓库约定 23）、仓库里装了 `tsx`；真机模式还要求 PATH 上有 `openclaw`（预检会跑一次 `openclaw --version` 并写进报告）。
- `SAC_CPU_LOCK` 只包住「构建 task-engine」那一步（不设就直接跑）。本次演练是把整个脚本经 cpu-lock 跑的，两种都行。
- 它做什么：临时目录里造一个一次性 git 仓库 + 数据目录，以 `STRATIX_OPENCLAW_EXEC=1` 在自动挑的空闲端口上起一个服务实例（避开 7723 那个实例与开发缺省端口）→ 经它的 MCP 派两条探针任务（worker 打印 `/proc/self/status` 的 `NSpid`、`pwd`，再 `sleep`）→ 探针 A 正常跑完，采「祖先链」「usage」；探针 B 跑起来后取消，采「残留进程数」「收干净的时延」→ 一张表落到 `reports/sac/openclaw-exec-gate.md`。
- 不碰生产：`STRATIX_*` 环境变量里只原样传 `STRATIX_CLI_ENV` 与 `STRATIX_RATE_LIMIT_QUOTA_GROUPS`，其余（含 `DATA_DIR` / `PORT` / `WS_PORT`）一律不继承。
- 四项怎么判：

| # | 门禁项 | 过的条件 |
| --- | --- | --- |
| 1 | shell 祖先链在 bwrap 内 | 两条探针都满足：探针 sleep 在任务 ns 里；ns init（ns 内 PID 1）是 bwrap 监视者的直接子进程；监视者在宿主 ns、argv 是 Stratix 的包裹、在门禁拉起的服务实例的进程组里；service 实际 spawn 的 argv 与现场调 `buildOpenclawExecArgs` 取的期望逐项一致；worker 是 `openclaw agent exec` 的后代；worker 回报的 `NSpid` / `pwd` 与宿主看到的一致 |
| 2 | killTree 后残留进程数 | 取消后 10 秒内清零、窗口结束时残留 0、无反弹；`setsid` 过的后代观察到了；取消按「在跑 → 受控停止」落地 |
| 3 | 取消后收干净的时延 | 首次清零 ≤ 3000 ms（`--max-cleanup-ms`） |
| 4 | usage 非空 | 服务日志里有 `[cli-transport] openclaw 用量 input=… output=… total=…` 且 `total > 0` |

- 常用选项：`--report <路径>`（缺省 `<仓库根>/reports/sac/openclaw-exec-gate.md`；`--rehearse` 缺省落系统临时目录）、`--model <id>`（给探针角色绑模型，顺带验证 `--model` 真的进了 argv）、`--timeout-s <N>`（单条探针等待上限，缺省 600）、`--keep`（保留临时目录）。全部选项见 `--help`。
- 只验脚本自身、不起任何 agent：`bash scripts/sac-openclaw-exec-gate.sh --rehearse --skip-build --report <路径>`（约 25 秒）。
- 退出码不是 0 时，临时目录 `/tmp/sac-b06a-gate-*` 会保留（服务日志在里面的 `service.log`），看完要人工删。

## 9. 给集成者的提示

1. **怎么开 / 怎么退**：service 进程环境里设 `STRATIX_OPENCLAW_EXEC=1`（只认 `1`）。去掉就是网关路径，逐字不变。`TMPDIR` 钉在 `<数据目录>/tmp`（`task-execution.ts:290`；数据目录取 `deps.dataDir ?? resolveRuntimePaths().dataDir`，`:311`）。
2. **开关还没写进文档**：`STRATIX_OPENCLAW_EXEC` 现在只出现在源码与门禁脚本里。`docs/AGENT-MATRIX.md:15` 那张表（`STRATIX_DSH_RUNNER` 记在那里）不在本切片写范围，集成时需要补一行。
3. **工具面**：合同的 19 项 deny 逐项实现了，但它是加在 `coding` 档**之上**的收窄。按上游 v2026.12.1 的工具表（`dist/tool-catalog-Bd3m7MiS.mjs` 的 `resolveCoreToolProfilePolicy("coding")`），`coding` 档 58 个工具里 deny 直接命中 12 个（`sessions_send`、`conversations_send`、`sessions_spawn`、`sessions_yield`、`subagents`、`sessions_list`、`sessions_history`、`sessions_search`、`gateway`、`plugins`、`automations`、`process`）；另有 7 项（`message`、`group:messaging`、`openclaw`、`cron`、`nodes`、`computer`、`group:ui`）本来就不在 `coding` 档里，防的是别处把档位放宽。字面上没被 deny 命中的还有 46 个，其中 `screen` / `theme` / `dashboard` / `terminal` / `portal` 属于 `group:ui`（上游的组表 `docs/gateway/config-tools/tool-policy.md:72-84`，按组一并禁掉）⇒ worker 仍拿得到的是 41 个。其中值得看一眼的：`sessions_create`、`sessions`、`conversations_list`、`conversations_turn`、`session_status`、`suggest_task`、`github_publish`、`secrets`、`bundle-mcp`。这不是本切片的验收项（合同清单是给定的），真机门禁四项也不测工具面。
   **配置这一层已经核对过（只读，没有起任何 `openclaw` 进程）**：把这份 override 的 JSON 喂给上游包里的核心配置校验 `validateConfigObject`（v2026.12.1）—— 单独、叠在 exec 自己的缺省上、再叠上本机用户配置，三份都是 `ok`，归一后 `profile="coding"`、`deny` 19 项、`elevated.enabled=false`、`skills=[]` 原样保留（日志 `b6-verify/override-validate.log`）。上游的合并次序是「exec 缺省 < 用户配置 < `--config-override`」（数组整体替换），所以这份 override 确实盖得住用户配置：本机用户配置的 `tools.profile` 是 `full`，不带它时 exec 的档位就是 full、没有任何 deny；本机也没有哪个 agent 单独设 profile / skills。两点保留：上游自己用的是「核心 + 插件」两级校验（`validateConfigObjectWithPlugins`），这里只跑了核心那一级（override 只碰核心键）；「配置合法」不等于「worker 真机拿到的工具面就是这样」，那要真机才算数。
4. **`profile` 与 `skills` 是缺省值**：exec 的身份是环境 owner agent（本机是 `main`，没有 `--agent`）。上游用户配置里若给某个 agent 单独设了 `agents.entries.<id>.tools.profile` / `.skills`，那一层优先（`docs/concepts/multi-agent.md:39`）；`tools.deny` 是「deny wins」，不受影响；`tools.elevated.enabled=false` 全局关，per-agent 只能更严。
5. **超时有两条路**：Stratix 自己的超时（空闲看门狗 / 任务超时）走 killTree ⇒ `timeout`，是既有口径。退出码 2 只在上游自己的 `--timeout` 到点时出现（缺省 `agents.defaults.timeoutSeconds`，不配是 48 小时，`docs/cli/agent.md:382`）。
6. **用量现在到哪**：`TransportEvent` 的 message / error / done 上可能带 `usage` / `costUsd`（CLI 没给就没有这两个键，旧 adapter 与旧 fixture 的事件形状逐字不变），另有一行日志 `[cli-transport] openclaw 用量 input=… output=… total=… costUsd=…`。上层还没有消费它（S00 §6.6 说的记账不在本切片）。
7. **会话**：exec 一轮一会话，`done.sessionId` 恒为 `null`，续发走「重讲一遍」。同一任务先在网关路径下跑出过会话 id、再打开开关去续发，会如实失败（`spawn_failed`，文案里写了怎么办）。

## 10. 没做的事

1. **真机门禁的四项**（合同规定由父会话跑）。脚本对真 `openclaw` 的行为一次都没验证过：模型是否原样执行探针命令、真实祖先链中间有几层、usage 的实际数值。演练只证明脚本自身的管线是通的。
2. exec 路径的超时（退出码 2）、限流 / 失败信封只有单测夹具，没有真机样本。
3. 工具面在真机上是否真的收窄（§9 第 3 条：配置这一层已核对，worker 实际拿到的工具面没有）。
4. S00 §6.7 清单的其余条目：`--unshare-uts` 下身份与审计、冷启动耗时、模态生成是否同轮返回、provider 经环境配置可用。门禁报告里也如实列了这些没覆盖。
5. **长合同的 argv 长度风险**（SPEC 要求记下）：prompt 是单个 argv 项，单参数上限 `MAX_ARG_STRLEN` = 131072 字节（`getconf ARG_MAX` = 2097152 是总量上限）。与网关路径的 `--message <prompt>` 同一量级 —— 没有变好，也没有变坏。现成的缓解是 `--message-file <path>`（读文件；`-` 才需要 stdin，而 `node-process.ts:116` 现在是 ignore）。SPEC 要求保持单参数传法，本切片没做。
6. `--model` 的兜底链：exec 的 `--fallback` 是旗标（可重复，要求同时给 `--model`），网关路径的兜底链来自 agent 配置。带 `--model` 的 exec 是否还认配置里的兜底链，没有核实。
7. durable exec（systemd user unit）会逃出 PID namespace，只靠 deny 里的 `process` 堵；没有让 worker 去试。
8. 开关的文档（§9 第 2 条）。

## 11. wave-a 评审收修（FIX r1，2026-12-10）

评审 `reports/sac/REVIEW-wave-a.md` 对本切片提了两条 major：B06a-1（deny 清单漏掉危险工具）与 B06a-7（`--config-override` 的 deny 是替换语义，注释写得不准）。收修记录在 `reports/sac/FIX-wave-a-r1.md`；这一节只记与本切片直接相关的两件事。

### 11.1 B06a-1：deny 清单从 19 项补到 42 项

- **没改前 19 项**（合同顺序原样保留，单测仍逐项对照），23 项**追加在后面**（`OPENCLAW_EXEC_DENIED_TOOLS`）。
- 名字逐项对照上游工具表取的（v2026.12.1，`dist/tool-catalog-Bd3m7MiS.mjs` 的 `resolveCoreToolProfilePolicy("coding")` 与组表；只读探针、没起任何 openclaw 进程）：`coding` 档 58 件，禁完合同 19 项余 41 件。新加的 23 项展开后是 27 件，全部落在这 41 件里（没有写错的死条目）；禁完之后 worker 还拿得到 **14 件**：`ls` / `read` / `write` / `edit` / `apply_patch` / `exec` / `view_image` / `image_generate` / `music_generate` / `video_generate` / `skills_read` / `skills_search` / `skill_library` / `decision_evaluate`。

| 类 | 加进 deny 的条目 | 展开后禁掉的工具 |
|---|---|---|
| 密钥 / 以 owner 身份对外行动 / 多出来的执行面与挂载面 | `secrets` / `github_publish` / `github_identity_status` / `bundle-mcp` / `code_execution` | 同名 5 件 |
| 跨会话与 agent 间协作剩下的面 | `sessions` / `sessions_create` / `session_project` / `session_status` / `conversations_list` / `conversations_turn` / `presence` / `agents_wait` | 同名 8 件 |
| 跨会话记忆与个人指令 | `group:memory` | `memory_search` / `memory_get` / `personal_instructions` |
| 与人交互 / 改 agent 级状态 | `ask_user` / `suggest_task` / `dismiss_task` / `create_goal` / `update_goal` / `get_goal` / `progress_card` / `skill_workshop` | 同名 8 件 |
| 出网检索 | `group:web` | `web_search` / `web_fetch` / `x_search` |

- **单测**（`src/app/__tests__/cli-transport-openclaw-exec.test.ts`）：完整清单 42 项逐项断言（合同 19 项在前、收修 23 项在后、无重复、导出常量冻结）；另加一条把「41 → 14」钉住 —— 那 41 件的上游快照写进了测试，新加的每一项都得是快照里真有的工具或工具组成员，禁完剩下的必须恰是那 14 件。上游升版后这个快照要重取。
- **取舍**：出网检索三件（`group:web`）也禁了。评审把它列在要害里（worker 以 owner 身份出网），代价是 worker 查不了线上资料 —— 任务合同里需要联网查资料的，得由引擎把资料放进合同，或者有意识地从清单里拿掉这一行。模态生成四件与 `exec` 留着：模态任务与跑验收命令要用。
- **仍然只是配置层**：「配置合法 / 清单对得上」不等于「worker 真机拿到的工具面就是这样」。真机门禁四项不测工具面；要实测得在门禁里加一项（起 exec 后让它 `tools/list` 或试着调一件被禁的工具）。**没做。**

### 11.2 B06a-7：`--config-override` 的数组是替换语义 —— 清单必须整份给出

- 上游 `applyExecConfigOverrides` 把每一层 override `mergeDeep` 到生效配置上，数组是**整体替换**不是并入（`dist/deep-merge-*.mjs`）。⇒ 这份 override 里的 `tools.deny` 会**顶掉**上游用户配置里全局的那一份 `tools.deny`：不在 `OPENCLAW_EXEC_DENIED_TOOLS` 里的全局条目，在 exec 形态下**不生效**。
- 处置（按裁决，不改行为）：注释改准（`OPENCLAW_EXEC_DENIED_TOOLS` 与 `openclawExecConfigOverride` 的文档注释），并在本节写明 —— **要给 worker 多禁一件，加进 `OPENCLAW_EXEC_DENIED_TOOLS`，不要写在部署侧的全局 `tools.deny` 里**。§9 第 4 条里「`tools.deny` 是 deny wins，不受影响」说的是「被禁的放不回来」，仍然成立；它没说的是「全局 deny 里不在清单上的会被顶掉」，以本节为准。
- 没做的（留给集成者判断）：把上游全局 `tools.deny` 读出来与清单合并后再放进 override。那样要让 adapter 读 owner 的配置文件（现在它不读），而且 §3 第 3 条的「override 只碰核心键、三份配置都过校验」要重核；本机现状 owner 没配全局 deny，属 latent。

