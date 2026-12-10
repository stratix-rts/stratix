# SAC FIX4b · 真唤醒最后闭环 + 两条池规则 major

> 收修单：REVIEW3-wave-a 六条 major（R3-01 / R3-02 / R3-03 / R3-08 / R3-09 / R3-10）。
> 现场：worktree `stratix-sac-fix4b`，分支 `sac/fix4b-wake-loop`，基点 `1d79380f`（wave-a 头）。
> 本单五个提交（全部在本分支，未 push / 未 merge / 未 amend）：

| # | 提交 | 内容 |
|---|---|---|
| ① | `8e288763` | R3-01 `STRATIX_DISPATCH_WAKE` 缺省改开 |
| ② | `1583939d` | R3-02 worker 进程退出有人管（adapter 退出上报 → 泵端口 → `endPullTaskRound`） |
| ③ | `d915cb84` | R3-03 令牌投递闭环（开工 prompt 明说令牌收尾 + e2e） |
| ④ | `0d9ef641` | R3-08 pool 必填（缺 pool 不再回退隐式池 + 读口迁移） |
| — | `05fcb23a` | R3-08 波及：capability 读面夹具补 pool（存量 pool-less 夹具吃读口告警） |
| ⑤ | `45d9bd72` | R3-10 等副驾不占池位（needs_copilot 不计并发位与池占用） |

## 1. 逐条去向

### R3-01（= F-07 未修）真唤醒缺省开 —— `8e288763` ✅ 修

**改动**（`src/app/services/dispatch-pump-service.ts`）：

- `parseWakeSwitch` 缺省翻转：不设 / 空白 / `'1'` ⇒ 开；只有显式 `'0'`（含 `' 0 '`）⇒ 关；写歪值仍按关 + 告警（错误文案同步改写，不回显取值）。
- 缺省开 ⇒ wake 端口注入真 adapter（OpenClaw 通道真起进程）；其它通道仍 `channel_not_supported` 记事件，与 B05b 合同一致。

**评审的三个建议逐一对照**：①「真唤醒关着时不签票（或票随启动确认窗口收缩）」——本单没有做「关着不签票」，父会话裁的口径是缺省开，关是显式退出（`'0'`），关闭态行为与 B05b 合同逐字一致（票照签）。这条的另一半（关闭态是否还该签票）留给父会话，未裁未动。②「两个开关绑成一组」——未动，两开关仍独立（`STRATIX_DISPATCH_PUMP` / `STRATIX_DISPATCH_WAKE`）。③「`wake-e2e.test.ts:278-294` 那条用例要跟着改」——已改：该用例从「缺省零进程」改为显式 `STRATIX_DISPATCH_WAKE=0`，并新增「缺省开全闭环」用例（不注入 env，走 process.env 即缺省）。

**证据**：
- `dispatch-pump-service.test.ts`：开关显式关（`'0'` / `' 0 '`）+ 缺省开（undefined / 未设 / 空串）用例；`parseWakeSwitch` 断言翻转；三条吃旧缺省便宜的用例补 `env: {STRATIX_DISPATCH_WAKE: '0'}` 保语义不变。定向 jest 全绿（45 通过 → 最终全量见 §4）。
- `dispatch-pump-wiring.test.ts`：新增「F-06 wake 缺省开」用例 —— 清环境 + shim 起进程 + `wake_spawned` 事件 + worktree 落盘 + 「日志实现」日志消失 + `stop()`×2 起停干净 + 租约文件清掉（评审要的「起停干净补用例」在此）。12 用例全绿。
- 评审 E4-A 场景（缺省 26 分钟空转）不再成立：缺省下票签出即有真进程被叫起来。

### R3-02 worker 进程退出有人管 —— `1583939d` ✅ 修

**改动**：

- `src/app/services/wake-adapter.ts`：新增 `onProcessExit` 回调口与 `WakeProcessExitInfo`（taskId / workerId / wakeTicketId / channel / exitCode / outputTail）。`wakeOnce` 三条退出路径都上报，恰好一次：
  - **跑过启动确认窗口后退出**（正常 / 被杀）：`handle.exit` 落定 → release + 上报（`outputTail` 来自新加的 `collectStdoutTail` —— stdout 逐行收敛进有界缓冲，行 ≤200 字、留尾 8 行，不等流闭合，进程死了也能拿到尾巴）。
  - **窗口内 exit 0**（一起来就正常退）：立刻上报 exit=0（这正是评审 N-01 指出「窗口内 exit 0 被当成唤醒成功」的场景——唤醒判定不动（B05b 合同），但退出有人管了）。
  - **窗口内非 0 退出**：不上报（走 B05b 原路径 wake_failed ⇒ 泵下一拍重排）。**设计裁决**：窗口内非 0 归泵的重试 / 重排合同，若也上报会把「重试一次就回来」的任务过早收 failed，破坏 B05b 的重试语义。评审建议「`handle.exit.then(...)` 里调 `endPullTaskRound`」在窗口后路径逐字落实。
  - 回调抛错只进日志（`[wake-adapter] 进程退出上报失败…`），不炸唤醒主路径。
- `src/app/services/dispatch-pump-service.ts`：端口加可选 `endPullTaskRound`（结构化类型，不 import task-service）；adapter 构造时按「端口存在才接线」透传；收到上报调端口并打一行日志（收尾 = failed(无结局) / kept(已有结局 / 提问挂起 / 不在办)）。
- `src/stratix-gateway/service/stratix-service.ts:683` 一行：pump ports 接 `endPullTaskRound: (request) => executionLoop.endPullTaskRound(request)`（executionLoop = taskService，`runPullTaskRound` / `endPullTaskRound` 从此有生产触发点）。

**评审建议里没做的**：「票过期 / 租约过期后由泵收尾」——租约过期收尾属 task-service 巡检语义（`sweepPullLeases`），不在本单写范围内，未动；「阻塞提问在真唤醒形态下的续跑路径要单独出设计」——同属父会话裁（R3-02 评审原文也只说「要单独出设计」）。

**证据**（端到端，评审要的真进程 e2e）：
- `wake-e2e.test.ts` 新用例：真 spawn `process.execPath -e "…300ms 后 console.log('worker 干了一半就退出'); process.exit(0)"` ⇒ 任务 `failed`、`reason=worker_exited_without_result`、`attempts = claim_epoch + 1`。全链：真组合根 + 真 pump + 真 adapter + 真 MCP host + 真子进程。
- `wake-adapter.test.ts` 四条：跑过窗口退出上报一次（含 stdout 尾巴）/ 窗内非 0 不上报 / 窗内 0 立刻报 exit=0 / 回调抛错只进日志。
- `dispatch-pump-service.test.ts`：端口透传用例。定向 jest 全绿。

### R3-03 令牌投递闭环 —— `d915cb84` ✅ 本单部分修（其余见「没做的」）

评审 §2.1 的核心实测：认领回执教 worker「以 scope_token 携带……查状态 / 结果」，但只读工具不声明该键 ⇒ 真 worker 第一件只读工具上就被 schema 门逼着摘令牌；而不带令牌 = legacy 全权。**本单裁的口径**（派单原文）：「wake prompt 里必须含认领回执的 scope_token 使用说明；三件结局工具只带令牌时凭令牌身份收尾；补端到端用例」——即结局（complete / fail / question）的令牌投递闭环，只读工具的令牌声明不在本单。

**改动**：

- `src/app/services/wake-adapter.ts` `buildWakePrompt` 协议段加一句：**「报结局只带 scope_token 就能收尾，不必再带 wake_ticket / worker_id：做完调 stratix_task_complete，…」**——prompt（≤4000 码点截断不变）从此与 `pull.ts:667` 认领回执的教学一致：worker 手里的令牌就是结局身份，不必保留票密钥 / 自报 worker_id。prompt 合同测试补两条断言。
- e2e 补只带令牌的结局用法：认领后**只带 `scope_token`** 调 `stratix_task_question`（非阻塞）⇒ 回执 `{task_id, status:'running', stage:'implementing', blocking:false, claim_epoch, identity}`——凭令牌身份收尾的全链在真 MCP 协议路径上钉住。（complete / fail 只带令牌的路径由 A3 既有用例与守门用例覆盖；question 是本单补的第三件。）

**本单没做的（R3-03 的剩余半边，逐条留给父会话 / 下一单）**：

1. `stratix_task_status` / `stratix_task_result` / `stratix_registry` / `stratix_capability_get` 补声明 `scope_token`（评审建议 ① 的主体）——落点 `src/stratix-gateway/mcp/tools/task.ts` 等，**不在本单写范围**（派单白名单只含 `tools/pull.ts` 且限追加式）。
2. 「真唤醒形态下收紧『不带令牌 = 全权』」（建议 ②）——安全口径变化，须父会话裁（收紧会把 E6-6 那类自报身份的调用全部打回去，也可能打断现存 driver）。
3. `scope-guard.ts:5` 头注释与 `SAC-PUMP` 说明同步（建议 ③）——注释修正不在本单语义范围，未动。

**证据**：`wake-e2e.test.ts` token-only question 用例 + prompt 令牌收尾断言；`wake-adapter.test.ts` prompt 合同断言两条。定向 jest 19 用例全绿。

### R3-08 pool 必填 —— `0d9ef641` ✅ 修

评审：池归属 `record.pool ?? record.key` ⇒ 没写 pool 的记录绕过整套池规则。**本单口径**（派单原文）：「缺 pool 不再回退 `record.key`，视为『不在任何池』⇒ 不可被 match 选中，登记表校验时报 `pool_required`；已有记录缺 pool 补默认池（策略第一个池），迁移逻辑 + 用例」。

**改动**：

- `src/core/dispatch/match.ts`：
  - 池归属不再回退——`record.pool === undefined` 的记录不产出池归属（`DispatchWorker.pool` 类型注释标必填语义）。
  - 评审族排除（`capabilityBlock`）对 pool-less 记录不排除族（它本来就不参选，不该有副作用）。
  - `prepareTaskPools`：池只认「记录真写了该池」——pool-less 记录不把任何池变成可派池。
- `src/core/dispatch/pump.ts` `workerGroupsOf`：pool-less 记录不派并发位，计 `invalid`（决策侧同口径：`invalidWorkers` 计数、无计划）。
- `src/app/services/persistence/capability-store.ts`（读口迁移）：
  - `createNodeCapabilityStore` 新增可选 `defaultPool?: () => string | undefined`。
  - `load()` 时缺 pool 记录 > 0：有 `defaultPool` ⇒ 回填 `pool: fallback` + 尽力写回盘（persist 失败只告警不阻断读）+ 告警「pool_required：N 条…已回填默认池「x」并写回登记表」；无 `defaultPool` ⇒ 原样放行 + 告警「pool_required：…视为不在任何池、不进调度」。
  - 告警按记录键串去重（`poolRequiredWarned`），同一批键不刷屏。
  - **不动 `parseCapabilityRecord` 的 A0 文件格式契约**（`pool` 在文件格式层仍可选）——改它会让带存量记录的整张表降级为空表（坏文件路径），恰是评审 R3-08 要避免的次生灾害。`pool_required` 落在读口告警 + 调度排除，这是「登记表校验时报」的实现落点。
  - 组合根（`dispatch-pump-service.ts`）：缺省 store 传 `defaultPool: () => 策略第一个池`（策略没配池 ⇒ undefined ⇒ 原样放行 + 告警）。

**证据**：
- `capability-store.test.ts` 新 describe 两条：回填 + 写回盘 + 二次读无告警；原样放行 + 同批键只告警一次 + 盘上没动。
- `match.test.ts`：pool-less ⇒ firstChoice undefined；与 mini 共存 ⇒ 'mini'；评审任务缺 pool 不排除族。
- `pump.test.ts`：`workerGroupsOf` 跳过计 invalid；decide `invalidWorkers=1` 无计划。
- `dispatch-pump-service.test.ts`：端到端迁移——写 pool-less registry JSON + 两池策略 ⇒ tick 出计划 `worker.pool='mini'`、盘上写回、warns 含 `pool_required`。
- 全量波及一处：`capability.test.ts`（MCP 工具面）「带 key 回全文」用例的夹具记录没写 pool，R3-08 读口告警后其 `logs === []` 断言吃告警 ⇒ 夹具补 `pool: 'local'`（`05fcb23a`，不放宽断言，只让夹具回到无噪音世界）。

### R3-09 真机证据 —— ❌ 不做（按派单）

派单原文：「R3-09 不做（真机证据，父会话合并后跑）」。本单没起真 `openclaw agent exec`，没有真机记录。与 R3-09 相关、本单已垫好的部分：缺省开（R3-01）+ 进程退出有人管（R3-02）之后，真机实验即便 worker 中途死掉也会被收尾（`worker_exited_without_result`），不会留僵尸 `running`。评审的告诫（「拿到真机记录之前不在真实数据目录上打开」）随缺省开这一变化**需要父会话重新权衡**：缺省开 + 无真机记录 = 缺省路径就是未验证路径。这不在收修单能裁的范围里。

### R3-10 等副驾不占池位 —— `45d9bd72` ✅ 修

评审实测（E6c / E7）：阻塞提问与门禁转副驾都落在 `running` + `needs_copilot`，泵把它算在办 ⇒ 并发 1 的池整池停摆 4 小时，被挡住的任务还是瞬态门不进 unmatched。**本单口径**（派单原文）：「`pipeline.stage = 'needs_copilot'` 或阻塞提问挂起的任务不计入 worker 在办并发位与池占用，补用例（一条任务进阻塞提问 ⇒ worker 位立即释放，新任务可派）」。

**改动**（`src/core/dispatch/pump.ts` `decide()`）：`claimedByWorker` 统计跳过 `pipeline.stage === PIPELINE_STAGE_NEEDS_COPILOT` 的认领任务（`PIPELINE_STAGE_NEEDS_COPILOT` 从 `../task` 导入，经 worker-result 既有导出）。并发位（`loads` = claimed + pending）与池占用（`inFlight` 由 loads 累加）随之同时释放——位子立即可派新活。

**评审建议里没做的**：「等待超过几分钟仍无回答时发一条事件」「转副驾的超时与提问超时分开定」——都动 task-service / worker-result 的超时语义，超出「不占位」这一条的本单口径，留给父会话。

**证据**（`pump.test.ts` 新用例，对照式）：narrow 策略 mini 并发 1 ——
- 对照：任务 `implementing` 认领中 ⇒ `plans=[]` + `blocked={pool_full:1}`（评审 E6c 第 5 步的形状，占位如旧）；
- 任务 `needs_copilot` ⇒ 同一并发位立刻派新任务（plan `[t1, openclaw+mini#0, mini]`），池读数 `poolViews[0] = {pool:'mini', capacity:1, inFlight:1}`——inFlight=1 恰是「只含新成交任务」的证据：waiting 若仍计数，这条计划早被 pool_full 挡掉（见对照）。
- 门禁转副驾同落点（同是 `running` + `needs_copilot`），同一判法覆盖，不分支。

## 2. 写范围外的必要偏差（按 B05b 先例记录）

派单白名单：`wake-adapter.ts` / `dispatch-pump-service.ts` / `task-service.ts` / `match.ts` / `wake-ticket.ts` / `scope-guard.ts` / `tools/pull.ts`（追加式）+ 配套测试。实际还动了三处，均为完成派单语义的最小必要增量：

| 文件 | 偏差 | 为什么绕不开 |
|---|---|---|
| `src/core/dispatch/pump.ts` | R3-08：`workerGroupsOf` 跳过 pool-less 记录；R3-10：`decide()` 的 `claimedByWorker` 排除 needs_copilot | 池规则与并发位判法都住在 core 泵（A2/B05 切片产物）；只改 `match.ts` 则决策侧口径与 match 不一致（R3-08 的「不可被 match 选中」含决策面）。`task-service.ts` 在白名单但本条语义不落那里 |
| `src/stratix-gateway/service/stratix-service.ts` | 一行：pump ports 接 `endPullTaskRound` | R3-02 的「组合根接线」在组合根——评审原文即写「`handle.exit.then(...)` 里调 `endPullTaskRound`」，端口不接，adapter 的上报无处落地 |
| `src/app/services/persistence/capability-store.ts` | `defaultPool` 选项 + `migrateMissingPool` 读口迁移 | R3-08 的「已有记录缺 pool 补默认池 + 迁移逻辑」：登记表落盘在 store；不动它，存量记录无处回填 |

三处都未改任何既有用例语义；相关既有测试全绿（§4）。

## 3. 明确没做的事

- **R3-09 真机记录**：按派单不做（§1 R3-09 节）。
- **R3-03 剩余半边**：只读工具补声明 `scope_token`（`tools/task.ts` 不在写范围）、无令牌=全权的收紧、`scope-guard.ts:5` 注释修正（§1 R3-03 节）。
- **R3-01 关闭态不签票**：评审建议之一，父会话未裁口径，未动（§1 R3-01 节）。
- **R3-02 租约过期由泵收尾**：动 `sweepPullLeases` 语义，超出「进程退出有人管」，未动。
- **R3-10 等待事件 / 超时分离**：超出本单口径，未动。
- 所有 minor（N-01…N-20）：不在本单。本单顺手覆盖的只有 N-01 的「退出有人管」一半（窗口内 exit 0 现在会上报收尾；唤醒判定仍按 B05b 合同算成功）。

## 4. 门禁（五条，全部经 cpu-lock 串行，Node 23.11.1）

> 跑法：`env PATH="$(mise where node@23.11.1)/bin:$PATH" /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh <命令>`

1. **typecheck**：`npm run typecheck && npm run typecheck:app && npm run typecheck:tests` — 见附录 A。
2. **eslint**（只列改动源码文件，不列 `__tests__/`）：`npx eslint src/app/services/wake-adapter.ts src/app/services/dispatch-pump-service.ts src/app/services/persistence/capability-store.ts src/core/dispatch/match.ts src/core/dispatch/pump.ts src/stratix-gateway/service/stratix-service.ts` — 见附录 B。
3. **定向 jest**：改动面 7 个测试套件 + `npx jest src/architecture --runInBand` — 见附录 C。
4. **全量 jest**：`npx jest --maxWorkers=4` — 见附录 D。
5. **git diff --check**：`git diff --check origin/master..HEAD` — 见附录 E。

### 附录 A · typecheck（门禁 ①）

```
[cpu-lock] 开始：npm run typecheck
[cpu-lock] 结束 exit=0：npm run typecheck
[cpu-lock] 结束 exit=0：npm run typecheck:app
[cpu-lock] 结束 exit=0：npm run typecheck:tests
```

（后台任务整链退出码 0；task-engine dist 清单 fingerprint `40d9154e…` 随 build 重写。）

### 附录 B · eslint（门禁 ②）

命令（只列改动源码文件，不列 `__tests__/`）：

```
npx eslint src/app/services/wake-adapter.ts src/app/services/dispatch-pump-service.ts \
  src/app/services/persistence/capability-store.ts src/core/dispatch/match.ts \
  src/core/dispatch/pump.ts src/stratix-gateway/service/stratix-service.ts
```

```
[cpu-lock] 开始：npx eslint …（六文件）
[cpu-lock] 结束 exit=0：npx eslint …
eslint-exit=0
```

（eslint 干净时无输出；零告警零错误。）

### 附录 C · 定向 jest + architecture（门禁 ③）

定向（改动面 7 个测试套件，`--maxWorkers=2`）：

```
Test Suites: 7 passed, 7 total
Tests:       153 passed, 153 total
Time:        5.549 s
[cpu-lock] 结束 exit=0
```

architecture（`--runInBand`）：

```
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Time:        6.637 s
[cpu-lock] 结束 exit=0
```

### 附录 D · 全量 jest（门禁 ④）

`npx jest --maxWorkers=4`：

```
Test Suites: 1 skipped, 583 passed, 583 of 584 total
Tests:       19 skipped, 10036 passed, 10055 total
Snapshots:   0 total
Time:        44.031 s
[cpu-lock] 结束 exit=0
```

（skip 是仓内既有跳过项，与本单无关。首轮全量跑出 1 条失败 —— `capability.test.ts`
「带 key 回全文」，根因是夹具记录缺 pool 吃了 R3-08 的读口告警，夹具补
`pool: 'local'` 后单独提交 `05fcb23a`，本轮为夹具修后的干净全量。）

### 附录 E · git diff --check（门禁 ⑤）

```
git diff --check origin/master..HEAD   exit=0（无空白错误、无冲突标记）
```

## 5. 三句话结论

1. 六条 major：五条修完各一提交（R3-01 `8e288763` / R3-02 `1583939d` / R3-03 `d915cb84` / R3-08 `0d9ef641` / R3-10 `45d9bd72`），R3-09 按派单不做；每条的评审建议都有逐项对照（做了 / 没做 / 为什么），写范围外三处必要偏差已按 B05b 先例记录。
2. 评审 E4-A 的「缺省签真票不叫人」、E6b 的「进程退出没人管」、E6c/E7 的「等副驾池停 4 小时」、REVIEW2 F-11 的「缺 pool 绕过池规则」四条实测场景全部有对应用例钉住新行为；R3-03 只闭环结局半边，只读工具的令牌声明与无令牌收紧明确留给父会话。
3. 五条门禁结果见 §4 附录（typecheck / eslint / 定向 jest+architecture / 全量 jest --maxWorkers=4 / git diff --check）。
