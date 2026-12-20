# 失败语义三态细分 — 设计裁决记录（task_1797796927240_3）

- 日期：2026-12-21
- 分支：`stratix/task_1797796927240_3`（R2 续做 task_1797804645982_1 定稿）
- 状态：已实施（三态钉点齐；上轮门禁四连见文末，R2 复跑见文末附录）

## 1. 问题

CLI agent 任务的「超时」此前是一个码（`timeout`），三种成因混在一处：

| 成因 | 谁的责任 | 既有落点 |
|------|---------|---------|
| 任务合同墙钟预算用完 | 合同给少了 / 任务真的跑不完 | `timeout`（「执行超时：」） |
| CLI 上游调用超时（上游不吐 token） | 上游模型 / 服务 | `timeout`（上游自报原文透传） |
| 配额限流 | 账号配额 | `rate_limited`（task_268 口径） |

混码的代价：任务自动降级/复轨（mission-deferral）无法把「预算用完」当运营死因单列，
worker-record 的 `timedOut` 判据分不开「合同到期」与「上游超时」，复盘问「这单是给少了
时间，还是上游挂了」只能靠读文案猜。

## 2. 路线裁决：marker-field，不扩词表

**结论：transport 失败码词表（`TransportErrorCode` / `TaskTransportErrorCode`，8 码）零成员增删。**

原蓝图是「直扩词表」（新增 `wall_clock_timeout` / `call_timeout` 两个码）。实施时推翻，理由：

1. 词表被**跨层穷举消费**：
   - chat-service `ERROR_LABELS`（穷举 `Record<TaskTransportErrorCode, string>`）——扩成员
     必须同步补 label，否则编译期报错；
   - task-engine 镜像词表（tests 里钉死 `toEqual([...8 码])` 断言）——扩成员要改 engine 测试；
   两处都在本单改动面之外（R1 的教训：词表成员是公共契约，一动就传导）。
2. 两种超时的**消费面本来就在不同层**：墙钟超时的判据消费在任务结算面（task-service），
   上游调用超时的判据消费在 transport 事件流；码的归属跟着消费面走，不必共用一张词表。

三态落地形状：

| 态 | 码面 | 机制 |
|----|------|------|
| ① 墙钟超时 | **不进 transport 词表**；任务结算面新码 `wall_clock_timeout` | runtime 文案换头「墙钟超时，已终止进程」+ 尾巴「（合同 timeout-ms=N，实际存活 Nms）」（`wallClockDeadlineAt` 为 null 不附尾巴）；`transportFailureText` 认 `event.code==='timeout' && message.startsWith('墙钟超时，')` ⇒ 剥头接任务级前缀「墙钟超时：」⇒ `taskFailureCode` 前缀表判新码 |
| ② CLI 上游调用超时 | **不改码**（仍是词表成员 `timeout`，legacy 语义收窄为专指这类） | runtime 事件加可选结构化标记 `callTimeout: 'call_timeout'`（marker 先例 = `adapterCapability`）；dsh 的 `isDshCallTimeoutMessage`（`/^调用超时[:：]\d+ms/`，全半角冒号都认，宁窄勿宽）与 openclaw 信封重映射负责打标 |
| ③ 配额限流 | `rate_limited` 现状保留 | task_268 口径一字不动；限流语境永远优先于调用超时判据（先判 rate_limit，命中即回，不打 callTimeout 标） |

## 3. 关键取舍

1. **runtime 文案换名的防撞理由**：原「调用超时，已终止进程」与上游自报的「调用超时:120000ms
   无输出」共享「调用超时」四字头——字符串层面无法区分「driver 杀的」与「上游说的」。
   墙钟分支改「墙钟超时，已终止进程」，结算面只认串首，认漏 ⇒ 维持 `timeout`（不会更坏）。
2. **尾巴单位用毫秒不用秒**：钉点测试大量使用 fake timers，秒级取整会产出「合同 0s，实际存活
   0s」这种噪声读数；毫秒原值（`wallClockDeadlineAt - startedAt`）在真实与假钟下都稳定，且
   单位名 `timeout-ms` 与任务合同字段同名，读的人能对上。
3. **死亡来源链补两级瘦身阶梯**：timers 串加 `;call=` 段后整链 +7 码点，旧的 200 码点瘦身
   阶梯会把 `lo`（死前最后一条输出，R7 的首要目的）从所有档位挤掉。修法 = 在「剥 sig」与
   「剥 lo」之间插两级「先剥 sig」——exit=128+N 能反查信号，`lo` 不可复得，丢可反推的、保
   不可复得的。信号名的人话版仍在 `deathSourceChainNotes`。
4. **mission-deferral 第四码**：`OPERATIONAL_FAILURE_CODES` 增 `wall_clock_timeout`——预算
   用完是运营死因（该自动降级/复轨），上游调用超时仍走 `timeout` 老码，自然已在名单。
5. **eval-optimize-loop.ts:945 不改**：`failure.code==='timeout'` 判据在码面不变的前提下
   语义自动收窄（现在恰好专指上游调用超时，正是该循环关心的「重试是否有效」的判据），改了
   反而要引入对 marker 的依赖；取舍 = 不改，留待 marker 出现真实消费需求再动。
6. **worker-record `timedOut` 双码判据**：`'timeout' || 'wall_clock_timeout'`——两种超时都算
   「超时过」（统计面口径不变），但来源码已可区分。

## 4. 改动清单（file:line 为实施时快照）

### packages/task-engine
- `src/result.ts:229-232` — 导出 `WALL_CLOCK_TIMEOUT_FAILURE_CODE` / `WALL_CLOCK_TIMEOUT_FAILURE_PREFIX`；`src/result.ts:291` 前缀表增 `[墙钟超时, wall_clock_timeout]`（插在 `['执行超时','timeout']` 之后，third 字就分岔「执/墙」，次序安全）。
- `src/mission-deferral.ts:71` — `OPERATIONAL_FAILURE_CODES` 增第四码。
- `src/task-failure-text.ts` — 仅文件头注释补 marker-field 说明；union 与 TASK_ERROR_LABELS 未动（8 码不变）。
- tests：`mission-deferral.test.ts`（名单四码钉）、`result.test.ts`（前缀映射 + legacy 钉回）。

### src/app/services/cli-transport
- `transport.ts:288` — `CALL_TIMEOUT_CODE = 'call_timeout' as const`；`transport.ts:483` — error 事件变体加 `readonly callTimeout?: TransportCallTimeoutCode`。
- `runtime.ts` — DeathTimerState 加 `callArmed`/`callFired`；formatDeathSourceChain timers 串加 `;call=` 段、瘦身阶梯补两级（取舍 3）；墙钟终态文案换头加预算尾巴。
- `adapters/dsh.ts:320,373` — `isDshCallTimeoutMessage` + 事件打标。
- `adapters/openclaw.ts` — 信封重映射与 exec exit 路打 `callTimeout` 标。

### src/app/services
- `task-service.ts:8799-8806` — `transportFailureText` 剥头接前缀（取舍 1）。
- `task-result.ts` — 转口导出 `WALL_CLOCK_TIMEOUT_FAILURE_CODE`。
- `worker-record-service.ts` — `timedOut` 双码判据（取舍 6）。

### 钉点
- `src/app/__tests__/task-failure-three-state.test.ts` — 三态各一钉（墙钟前缀 ⇒ 新码；dsh 上游超时 ⇒ `timeout` + `callTimeout` 标；限流不变）。
- `packages/task-engine/tests/result.test.ts` / `mission-deferral.test.ts` — engine 侧前缀映射与名单钉。
- 既有点位随文案/链串/timers 串同步：cli-transport / openclaw-exec / openclaw-stop / restart-reconciliation / task-artifact-rescue / death-source-replay（B-2 前缀期望随新语义改「墙钟超时：」）等。

### 文档
- `docs/UBIQUITOUS-LANGUAGE.md` §3 — 「墙钟超时」「CLI 上游调用超时」两词条 + v1.6 变更行。

## 5. 门禁四连（实施后实跑）

| 项 | 结果 |
|----|------|
| `npm run typecheck` | 绿 |
| `npm run typecheck:tests` | 绿 |
| `npx jest src/app/__tests__ src/stratix-gateway --silent --maxWorkers=1` | 6086 通过 / 6089（6090 内含 3 个 skip；4 个套件级红另行归因，见报告） |
| `git diff --check origin/master..HEAD` | 零输出 |

另：`git status --short scripts/repo-split/` 为空（未触碰禁区）。

---

## 6. R2 续做附录（task_1797804645982_1）

上轮做至验证收尾段被**调用超时**打断（failureCode=timeout，死因与病同名），本单把
56b055a6 全量补丁重放至新基线（逐文件与 origin/master 零分叉，`git apply` 干净落地）
并按本单验证纪律（只跑受影响套件 + 双面 typecheck，不做全量门禁、不做与分支无关的
flake 取证）复跑：

| 项 | 结果 |
|----|------|
| `npx jest packages/task-engine/tests --silent --maxWorkers=1` | 29 套件 / 492 用例全绿 |
| cli-transport 三套 + `task-failure-three-state`（新钉） | 4 套件 / 122 用例全绿 |
| 死亡链 / 退出结算 / 三通道 guard / 现场救援 / 结算对账 5 套件 | 5 套件 / 35 用例全绿 |
| SPEC 自验命令原样终跑（engine tests + 三套合并） | 32 套件 / 611 用例全绿 |
| `npm run typecheck`（根） | exit=0 |
| `npm --prefix packages/task-engine run typecheck` | exit=0 |
