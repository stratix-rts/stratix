# B05b 真唤醒 adapter + 令牌投递（F-01 / F-07 闭环）—— 实施报告

- 分支：`sac/b5b-real-wake`（基于 wave-a 最新头）
- 提交：
  - `ddb2da0d` feat(sac): B05b 令牌第二种载体 —— 工具入参 scope_token（F-01 上半）
  - `5a9c27b4` feat(sac): B05b 真唤醒 adapter —— exec 形态起进程 + wake_spawned / wake_failed 事件（F-01 下半 / F-07）
  - （第三个提交：e2e 测试 + 结局三件令牌身份支路（pull.ts，§3.4）+ docs 同步 + 本报告）
- 合同：`sac/specs/COMMON.md`、`sac/specs/B05b-real-wake.md`；背景 `DESIGN.md` §9.3 / §10；评审依据 `reports/sac/REVIEW2-wave-a.md` F-01 / F-07。

## 1. 做了什么（按 SPEC 四条）

### ① 真唤醒 `wakeChannelWorker(plan, ticket)` → `createWakeAdapter`

新文件 `src/app/services/wake-adapter.ts`，导出 `createWakeAdapter(options)` 回 `(plan, ticket) => Promise<{channel}>`：

- **通道判定**：`parseCapabilityKey(plan.worker.capabilityKey)`（第一个 `+` 处切）取通道段；只接 `openclaw`，
  其余通道 / 解析不出 ⇒ 抛 `channel_not_supported…`（不猜通道）。
- **开工 prompt**（`buildWakePrompt`，纯函数，≤4000 码点，超长截断且凭据段在最前）：票 id + 票密钥、
  任务 id 与标题（`titleFromTask`：spec.text 首行剥 `# ` → prompt 首行 → 任务 id）、
  任务 worktree 路径、交付协议一句话（claim → scope_token 入参随每次调用 → complete / fail / question）。
- **exec 形态**：恒用 B06a 的 `buildOpenclawExecArgs`（`agent exec` / `--cwd` / `--model` / `--config-override`
  42 项 deny / `--json` / `--` / prompt）。exec 是 wake 自己的参数，**不读 `STRATIX_OPENCLAW_EXEC`**
  （那口开关管既有执行环的形态，语义不同）。
- **ProcessFactory**：`options.factory(command, args, { cwd, env })`；组合根传
  `createNodeProcessFactory({ pidNamespace: true })`（bwrap 包裹）；`--cwd` 与进程 cwd 都钉
  `<dataDir>/task-workspaces/<taskId>/worktree`（wake 先 mkdir -p，git 允许 worktree add 进已存在空目录）；
  `TMPDIR` 钉 `<dataDir>/tmp`。
- **单次唤醒一个 worker / 不重复唤醒**：同一 `taskId|workerId` 已有进程在跑 ⇒ 拒（在跑登记，
  进程退出移除；表有界 —— 并发位数有限）。
- **启动确认**：spawn 后短窗口（缺省 `DEFAULT_WAKE_STARTUP_CONFIRM_MS = 1000`ms）内退出非 0 ⇒ 失败
  （带 stderr 尾巴，有界 200 字）；仍在跑或退出 0 ⇒ 成功返回，**不等任务跑完**
  （泵逐条 await 唤醒，不能被一份长任务押住）。
- **重试一次**（attempt 上限 2）：失败后 logger 一行再试一次，argv / env 与第一次逐字一致；仍败才交泵。
- **票密钥边界**：secret 只进 prompt；日志 / 事件 / 错误文案一律不带（测试断言兜底）。

### ② 令牌投递：guard 接受工具入参 `scope_token`

- `scope-guard.ts`：新增 `SCOPE_TOKEN_ARG_KEY = 'scope_token'` 与 `scopeTokenFromCallArgs(args)`
  （键不存在 ⇒ null；字符串 ⇒ 原文；非字符串 ⇒ `''` 交 verify 判 malformed —— 宁拒不提权）。
  `resolveMcpPrincipal(authorization, credentials, callArgs?)` 取令牌改为
  **头优先**：`scopeTokenFromAuthorization(authorization) ?? scopeTokenFromCallArgs(callArgs)`
  （头里有令牌形状只看头的；头里是非令牌形状凭据 / 没带头，才轮到入参）。
- `server.ts` tools/call：守门调用补第三参 `toolArgs` —— 守门仍只此一处、仍跑在 schema 门与注册表查找之前。
- `tools/pull.ts`：五件 worker 协议工具（claim / heartbeat / complete / fail / question）的 inputSchema
  各声明 `scope_token`（schema 门 `additionalProperties: false` 会拒未声明键，必须声明才能到达 handler）；
  claim description 改双载体口径。handler 不改（按键取值，多余键被忽略）。
- 宁拒规则：入参带 `scope_token` 键（哪怕空串 / 写歪）⇒ 按令牌处理，无效即拒、**不退回 legacy**；
  两种载体都没有 ⇒ 行为与此前逐字一致。
- **结局三件的令牌身份（e2e 揭出的闭环缺口，见 §3.2）**：`resolveResultIdentity`（pull.ts）原来只认
  `wake_ticket` / `worker_id` 两种身份—— worker 拿 `scope_token` 报结局会回 `invalid_arguments`，
  claim → complete 的闭环断在最后一步。现在「两样都没有、只带 `scope_token`」时走令牌支路：
  工具层在守门之后用同一凭据口再验一次（哈希查表、无副作用），取令牌绑定的 `workerId` / `epoch`
  组持有校验的 holder（服务层 `adjudicatePullTaskHolder` 口径不变）；显式 `claim_epoch` 优先，
  缺省用令牌绑定的 epoch。**边界**：`Authorization` 头载体的结局调用，工具层拿不到头（handler 只看得见
  入参）—— 仍要 `wake_ticket` / `worker_id`（行为不变）；回执 `identity` 标 `driver-fallback`（不细分）。

### ③ 开关 `STRATIX_DISPATCH_WAKE`

- `dispatch-pump-service.ts`：`DISPATCH_WAKE_ENV_VAR = 'STRATIX_DISPATCH_WAKE'`、`parseWakeSwitch(value)`
  （只认 trim 后 `'1'` 为开；非法取值 warn 一行「按缺省日志实现运行」并按关跑，不回显取值）。
- **缺省关 = 行为与现状逐字一致**：logOnlyWake 的日志行、事件（无 wake_spawned）、读口 —— 全部不变
  （测试逐字对照旧日志格式）。
- 开关开 ⇒ 泵造真 adapter（`dataDir` / 组合根工厂 / `ports.getState().tasks` 任务读口 /
  `wakeStartupConfirmMs`）；**显式注入 `wake` 优先于开关**（给了 wake 就不造 adapter，老测试全部不受影响）。
- `DispatchPumpSettings` 新增可注入：`env?`（service 级环境变量口，缺省 `process.env`，测试不碰进程级）、
  `wakeProcessFactory?`（测试注 shim）、`wakeStartupConfirmMs?`。

### ④ 泵 wake 端口接真实现 + 事件

- `core/dispatch/pump.ts`：`DispatchPumpEvent` 联合追加两成员（**写范围外必要偏差**，见 §3）：
  - `task.wake_spawned { at, taskId, workerId, channel, wakeTicketId }` —— wake 回执带 `{channel}` 才记；
    日志实现回 `void` ⇒ 开关关事件环逐字不变。
  - `task.wake_failed { at, taskId, workerId, wakeTicketId, detail }` —— detail 有界（尾部 200 字）。
- 泵 runTick 的 wake 段：成功且有 channel ⇒ 记 `wake_spawned`；抛错 ⇒ 原「撤票 + warn + wakeFailed 计数」
  不变，另记 `wake_failed` 事件。

## 2. 闭环（e2e，`src/stratix-gateway/service/__tests__/wake-e2e.test.ts`）

生产同一条组合根接线走完整链路：

```
createStratixService（真 TaskService + 真 pump + env 开关系注入 STRATIX_DISPATCH_WAKE=1
  + wakeProcessFactory 注入假 shim —— openclaw 二进制一次都不被调）
× 同一枚 createNodeTaskClaimCredentialService 实例挂上 createCoreMcpHost（中央守门）
→ 泵签票 → shim 收 prompt（args[0..1] = ['agent','exec']、--cwd 钉 worktree、TMPDIR、worktree 目录已建）
→ 从 prompt 取票密钥 → tools/call stratix_task_claim { wake_ticket, claim:true }（无 Authorization 头 —— 无头 worker 常态）
→ 回执 scope_token（st_ 前缀）→ 伪令牌 complete 被守门拒（task_scope_violation，isError 信封，任务不受影响）
→ 真令牌以 scope_token 入参 stratix_task_complete 放行 → 任务 status=completed、output=summary
```

对照用例：开关关（缺省）⇒ 泵照常签票排计划，但 shim 零调用、无 `wake_spawned` 事件、日志行逐字旧格式。

## 3. 与 SPEC / 写范围的偏差

1. **`src/core/dispatch/pump.ts`（写范围未列）**：事件联合追加 `task.wake_spawned` / `task.wake_failed`。
   SPEC 要做 4 明文要求「事件记 `task.wake_spawned …` / 重试后 `task.wake_failed`」，而事件类型定义
   就住在这个文件 —— 不改它无法按合同记账。改动为**纯追加**（联合多两个成员，无既有成员改动）。
2. **命名**：SPEC 写 `wakeChannelWorker(plan, ticket)`；实现导出的是 `createWakeAdapter(options)` 造出的
   wake 函数（泵的 `wake` 端口形状 `DispatchPumpWake`）。与 B05 报告里「wake 是可注入端口」的说法一致
   —— 函数职责相同（给 plan + 票，起 worker），名字按现有端口口径走。
3. **重试的语义**：通道不支持 / 任务不存在这类「重试也注定失败」的错误也按合同重试一次 ——
   泵侧不区分错误种类，重试的代价是一行日志，一致性优先（报告留档，测试断言了恰两次 spawn）。
4. **`resolveResultIdentity` 补令牌身份支路（pull.ts，写范围内；e2e 首跑揭出）**：SPEC ② 的字面只要求
   「guard 接受入参 `scope_token`」，但守门验过的令牌到结局三件的 handler 仍会被
   「需要 wake_ticket 或 worker_id」拒掉 —— 按 SPEC ① 我写进开工 prompt 的协议（「令牌以 scope_token
   入参随每次调用携带」）走的 worker 交付不了，F-01 / F-07 的「闭环」不成立。修法取与现有代码最一致的
   解释：令牌支路只在「票 / 自报两样都没有、只有 `scope_token`」时走，workerId / epoch 从令牌核出，
   服务层持有校验（`adjudicatePullTaskHolder`）一字未动（task-service.ts 禁改）。头载体报结局仍要
   票 / 自报（handler 看不到头，行为不变）—— 已作为边界写进 MCP-SPEC v1.34 与 §4.5。
5. **MCP-SPEC 版本**：Commit A 落了 v1.33（入参载体）；本提交追加 v1.34（结局三件的令牌身份载体）
   —— 同日两行，历史线性，不动已提交的 v1.33 行文本。

## 4. 共享文件清单（追加式最小增量）

| 文件 | 增量 |
|------|------|
| `src/stratix-gateway/mcp/scope-guard.ts` | 双载体常量 + `scopeTokenFromCallArgs` + `resolveMcpPrincipal` 第三参 |
| `src/stratix-gateway/mcp/server.ts` | tools/call 守门调用补 `toolArgs` 实参 + 注释 |
| `src/stratix-gateway/mcp/tools/pull.ts` | 五件工具 inputSchema 各声明 `scope_token`；claim description 双载体句；结局三件 `resolveResultIdentity` 补令牌身份支路 + 边界句同步（§3.2 / §3.4） |
| `src/core/dispatch/pump.ts` | 事件联合追加两成员（必要偏差，见 §3.1） |
| `src/app/services/dispatch-pump-service.ts` | 开关解析 + 真 adapter 接线 + 两事件记账 + 设置三参 |
| `docs/MCP-SPEC.md` | v1.31 → v1.34：五处 inputSchema、claim description、§2.32 / §2.34–§2.36 / §4.5 双载体与令牌身份段、版本表 v1.33 + v1.34 两行 |
| `docs/SAC-PUMP.md` | §5 真唤醒与开关、§8 两事件形状、§9 缺省行为段、§12 测试索引 |
| `docs/SAC-INVARIANTS.md` | §2 索引追加双载体与真唤醒开关两条不变量 |

写范围外未动的禁改清单：`task-service.ts`、`core/task/**`（除 wake-ticket.ts，本切片没需要改它）、
`core/dispatch-policy/**`、`core/labels/**`、`core/capability/**`、`core/needs-you/**`、`core/task/**`、DDL ——
`git diff origin/master..HEAD --stat` 全量核对见 §5 门禁⑤。

## 5. 门禁（五条，均经 cpu-lock 串行）

> 过程留痕：跑门禁期间另一 agent（C07）持锁且其 jest 挂住（9 分钟仅 26 秒 CPU），本切片全程排队等锁、
> 未绕锁；锁释放后各条均真实跑完。终局一轮（含 pull.ts 令牌身份支路修复后的全量复跑）：

① typecheck 三连：`npm run typecheck && npm run typecheck:app && npm run typecheck:tests` —— **OK**
   （三个 tsconfig 全过，含 task-engine dist 双构建与清单；Commit A / B 后各跑过一次，Commit C 后再跑一次）。
② eslint 改动源码文件（**不列 `__tests__/`**，六个源码文件：pull.ts / scope-guard.ts / server.ts /
   wake-adapter.ts / dispatch-pump-service.ts / core/dispatch/pump.ts）—— **ESLINT_OK（0 违规）**。
   过程中修过 1 处 `import/order`（dispatch-pump-service.ts：cli-transport 应排在 dispatch-policy-service 前）。
③ 定向 jest `src/app/__tests__ src/core/dispatch src/stratix-gateway/mcp src/stratix-gateway/service
   src/architecture --runInBand` —— **248 suites / 3554 tests 全过，0 失败**。
④ 全量 jest `--maxWorkers=4`（行为改动 ⇒ 必跑）—— **579 suites passed + 1 skipped、
   9952 tests passed + 19 skipped（= 既有基线）、0 失败**。
⑤ `git diff --check origin/master..HEAD` —— **干净**（无空白错误）；
   `git diff --stat <本切片基线>..HEAD` 核对：改动只落在写范围文件 + 共享文件 +
   `core/dispatch/pump.ts`（必要偏差，§3.1）；禁改清单（task-service.ts / core/task/** /
   dispatch-policy/** / labels/** / capability/** / needs-you/** / DDL）**零触碰**。

## 6. 测试里按新合同更新的一处既有断言（非放宽）

`dispatch-pump-service.test.ts` 既有用例「唤醒端口抛错 ⇒ 撤票、下一拍重排；泵不死」：
wake 端口抛错后泵现在会**额外记 `task.wake_failed` 事件**（SPEC 要做 4 的预期新行为），
事件清单断言从 `['task.wake_planned']` 更新为 `['task.wake_planned', 'task.wake_failed']`，
并补断言事件的 `taskId` / `workerId` / `detail`（含注入的错误文案）。同等严格，按新合同更新。

## 7. 没做的事（按 SPEC「不做」）

- 其它通道（claude 等）的真唤醒 —— 通道判定处如实回 `channel_not_supported`，等后续切片；
- 用量入账 —— 泵的 `readSpend` 口照旧，本切片不接；
- 评审与返修调度 —— 不在写范围。

## 8. 给集成者的提示

- 开产品开关只需环境变量 `STRATIX_DISPATCH_WAKE=1`（boot 链路零代码改动：泵缺省接线已经会读它）；
  组合根已传 `createNodeProcessFactory({ pidNamespace: true })` 作 wakeProcessFactory 缺省。
- HTTP 读口 `GET /api/dispatch/pump` 的 `events` 会开始出现 `task.wake_spawned` / `task.wake_failed`
  （开关开时）；读口路由本身仍是 §9「留给集成者」的第一处（B05 报告口径不变）。
- `WorldEvent` 总线仍是封闭联合（没加成员）；需要外送时走泵的 `onEvent`。
- worker 侧凭据链：prompt 里的票密钥 → `stratix_task_claim` 回执 `scope_token` → 之后每次调用
  以 `scope_token` 入参（或 `Authorization: Bearer` 头）携带。两种载体同一校验、头优先。
