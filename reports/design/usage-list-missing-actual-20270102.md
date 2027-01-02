# `stratix_usage_list` 真实 token 断点调查与最小修复合同

- 任务：`task_1798850527544_19`（R2，纯只读调查；本文件是设计，不是已实施修复）
- 调查者：垒青 / pinned Kimi；Node `v23.11.1`；CLI 自检 `0.1.5 / ops / offline=true`
- 基点：`a7ea4013d99ea4973b7a5e7dffb2b9fa5bde0be7`（开工时 `HEAD=origin/master`）
- 开工位置实测：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798850527544_19/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798850527544_19
```

## 1. 结论先行

`actual_total_tokens=0 / actual_found=false / count=0` 在本现场表示**没有实耗事件入账（unknown）**，不是“真实消耗为零”，也不是读面把已有实耗过滤掉。

首个断点在 **OpenClaw 网关形态的 adapter**：生产默认走 `openclaw agent --json`，真实回执的 `result.meta.agentMeta` 同时带 `usage` 和 `model`，但 `parseOpenclawOutput` 只读 session/text/error，输出事件不含 usage/model。最近刚补的是 **exec 形态**解析器，生产网关形态没有接上。

其后还有三个独立缺口，必须同批修，否则仍会出现不同形态的假“零账”：

1. **生产组合根没接 `onPullRoundUsage`**：即使 adapter 已给出 usage，pull 回合也在 `reportRoundUsage` 的 `undefined` 早退处消失。
2. **pull 上报没带实跑 model**：即使 token 落账，`event.model` 也没进入 `UsageEvent`。
3. **普通非零退出丢已见用量**：正常 message 带 usage 后进程退出非零，`nonzero_exit` 没展开 runtime 已保存的 usage/model；失败任务会再次变 unknown。

账本 append、预估/实耗分离聚合和 `actual_found` 投影本身工作正常。最小修复是四处窄接线 + 对应回归测试，不需要改账本格式、MCP 回执或 SQLite，也不能回填伪造历史账。

## 2. 调查口径与三个账本/执行形态

### 2.1 现场路径

派单要求先读 `facts.md`，但 worktree、主仓 `/home/hotjp/Work/stratix-autopilot` 和 `/home/hotjp/Work/stratix-autopilot-data` 下均无此文件。改用只读证据交叉定位：

- Stratix 数据目录：`/home/hotjp/Work/stratix-autopilot-data`；启动日志明确 `Database Initialized at: …/stratix.db.sqlite`。
- 普通任务账：`/home/hotjp/Work/stratix-autopilot-data/usage/YYYY-MM-DD.jsonl`，与 `src/app/services/usage-ledger-node.ts:41-44` 一致。
- OpenClaw 状态库：`/home/hotjp/.openclaw/state/openclaw.sqlite`，与 `src/app/services/cli-transport/openclaw-session-events.ts:11-25,57-58` 一致。
- 当前服务：journal 中宿主 PID `2740515`，与 `gateway-heartbeat.json` 的 `pid` 相同；只读查询，未重启、未写库。

### 2.2 Eval 自循环账不是普通任务账

`EvalOptimizeUsage` 住在 Eval 自己的状态/预算链（`src/app/services/eval-optimize-loop.ts:69-90,146`）。上一轮把 transport 的 token/model 接到这个结构的报告见 `reports/weak-model/eval-usage-transport-20270102.md:34-40`；该任务明确不改 cli-transport/task-service/UsageEvent。它不会让 Eval 轮次自动出现在 `<dataDir>/usage/`，也不能拿 Eval 测试绿证明 `stratix_usage_list` 已有普通任务实耗。

### 2.3 普通任务分 push 与 pull

- **push / wake**：`wake-adapter` 从 stdout 捕信封并抽 `UsageEvent`；生产 `onShiftUsage` 已在 `src/app/services/dispatch-pump-service.ts:780-786` 接到同一个 `createUsageLedger(...).append`。
- **pull / worker 回合**：走 cli-transport → `task-service.reportRoundUsage` → `onPullRoundUsage`。接口存在且测试已接，但生产组合根漏接，详见第 4 节。
- cached 增量报告只证明 exec → transport → task-service 的**已注入端口**路径（`reports/weak-model/cli-transport-cached-usage-20270102.md:21-25,40-49`），没有覆盖生产默认网关 parser 与组合根。

本现场近期工作由 pull worker 完成，因此不能把 push 的既有接线当作 pull 已落账的证据；同样，本调查没有把 push 判成断点。

## 3. 生产证据

### 3.1 目标任务及 usage 增量任务

对 `stratix.db.sqlite` 执行只读 `sqlite3 -readonly -json`，查询 `character_tasks` 与 `task_run_receipts`，关键结果为：

| task | Stratix 状态 | OpenClaw run state | session_id / 备注 |
| --- | --- | --- | --- |
| `task_1798844779602_1` | `completed` | `done`，seq=3 | `71c133fd-1c93-4e8c-9ab1-d06395c4e77e` |
| `task_1798833566736_16` | `failed`（墙钟） | `error`，seq=2 | cached R3 |
| `task_1798837213140_22` | `failed`（zero_change） | `done`，seq=3 | `87d8960d-fd34-446c-94a3-eec82f1fd845` |
| `task_1798829690038_10` | `completed` | `done`，seq=3 | `81f1516c-7bb7-4345-a8d1-dc4f94b1355a` |

对 OpenClaw 状态库只读查询 `audit_events`，目标任务 session 对应：

- run id `02e26cd2-ba4f-4506-b053-147fa3594bdb`；
- `agent.run.started` 于 `1798844822818`；
- `agent.run.finished / succeeded` 于 `1798844900949`，session_key 为 `agent:main:explicit:71c133fd-…`。

这证明目标任务确实跑过网关 run，不是“没执行所以合法为零”。其 Stratix `/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1798844779602_1/session.log:5-8` 也记录了执行开始、输出和 completed。

### 3.2 生产是网关形态，不是 exec 形态

2027-01-02 07:06:15 的服务日志原文：

```text
[openclaw-cgroup] 网关形态：真正干活的 agent run 跑在 openclaw gateway 服务的 cgroup 内 …
```

adapter 的选择点在 `src/app/services/cli-transport/adapters/openclaw.ts:757`：`options.exec ? parseOpenclawExecOutput : parseOpenclawOutput`。因此近期验收反复跑 exec 测试，并没有覆盖生产正在用的那个 parser。

runtime 只要见到 usage 就必打日志（`src/app/services/cli-transport/runtime.ts:3603-3608`）。对目标任务 07:07:00–07:08:25 的完整服务日志只读检查，未见 `[cli-transport] openclaw 用量 …`；这与 gateway parser 没形成 `seenUsage` 一致。

### 3.3 原始账本只有预估，读面没有丢已有实耗

`/home/hotjp/Work/stratix-autopilot-data/usage/2027-01-02.jsonl:18` 是目标任务唯一记录：`inputTokens=0 / outputTokens=0` 且带 `estimate`，估算 98000；同文件第 11、13、15 行分别是 Eval/cached 相关任务的预估。调查时用只读 Node 脚本逐行解析全部日账，结果：

```json
{"estimate":1007,"actual":0}
```

2026-12-29 至 2027-01-02 的逐日 actual 也都为 0。也就是说不是 `summarizeUsageEstimates` 找到实耗后显示错，而是根本没有不带 `estimate` 的事件可读。预估记录由独立受理面写入（`src/stratix-gateway/mcp/tools/fanout-cost-preflight.ts:587-597`），所以“估算持续出现、actual 恒缺失”与执行链断开的形状完全吻合。

### 3.4 同版本真实网关回执确实带 usage/model

仓内保留的真实 OpenClaw 2026.12.1 网关回执 `reports/design/exec-cwd-eval/02-gateway-tools.stdout.json:14-35`：

- `result.meta.agentMeta.model = glm-5.3-flash`；
- `usage.input=42436`、`output=1105`、`cacheRead=65408`、`cacheWrite=0`、`total=108949`。

这不是手写测试 fixture。`reports/design/exec-cwd-eval/01-exec-cwd-probe.stdout.json:11-17,33-35` 则证明 exec 形状也有 `total` 与顶层 model；两种形态都能提供事实，缺的是各自正确的接线。

**证据边界**：目标任务原始 stdout 没有落盘，OpenClaw `diagnostic_events` 在该时段也为空，因此不能还原它的精确 token 数，报告不虚构一个数。首断点由“同版本真实网关回执 + 目标任务确为网关 run + 当前函数对该真实形状的实测输出”共同确立。

## 4. 逐跳定位：第一处“输入有、输出没有”

| 跳 | 输入 → 当前输出 | 结论与实证 |
| --- | --- | --- |
| OpenClaw 网关回执 | `result.meta.agentMeta.usage/model` → JSON 文档 | 输入侧有事实，见 §3.4。 |
| **① gateway adapter（首断点）** | 完整 usage/model → 仅 `session + message` | `parseOpenclawOutput` 已取 `agentMeta`（`src/app/services/cli-transport/adapters/openclaw.ts:201-210`），message 在 `src/app/services/cli-transport/adapters/openclaw.ts:259` 不带任何 usageFields，aborted/error 在 `src/app/services/cli-transport/adapters/openclaw.ts:261-272` 也不带。**这里首先发生“输入有、输出没有”。** |
| runtime 正常收尾 | message/error 有 usage → done 可带 usage/model | `noteUsage` 与 `usageFields` 在 `src/app/services/cli-transport/runtime.ts:1848-1858`，采集在 `src/app/services/cli-transport/runtime.ts:3094-3097`，done 展开在 `src/app/services/cli-transport/runtime.ts:3548-3554`。输入存在时此跳可用；当前 gateway 输入已被①抽空。 |
| runtime 普通非零退出 | 已见 usage/model → `nonzero_exit` 无二者 | `src/app/services/cli-transport/runtime.ts:3516-3536` 没展开 `usageFields()`，是后续独立断点③。 |
| pull `reportRoundUsage` | done/error usage → `UsageEvent` | done/error 调用点在 `src/app/services/task-service.ts:10018-10026`；但 `src/app/services/task-service.ts:9898-9900` 在端口 undefined 时直接返回，且 `src/app/services/task-service.ts:9902-9911` 只传 token，不传 event.model。 |
| **② 生产组合根** | 可选端口 → 实际 undefined | `createServiceTaskExecution` 从 `src/stratix-gateway/service/task-execution.ts:1089` 构造到 `src/stratix-gateway/service/task-execution.ts:1250`，没有 `onPullRoundUsage`。全仓生产搜索只有接口/读取点，唯一赋值在测试 harness `src/app/__tests__/task-service.test.ts:408-412`。 |
| UsageEvent 持久化 | 合法事件 → JSONL | `src/app/services/usage-ledger-node.ts:97-105` 原样 append；临时目录实测可写可读，非断点。 |
| 聚合/投影 | 无 estimate 事件 → `actual_found=true` | `src/app/services/usage-reading.ts:347-370` 按同 taskId 实耗是否存在设置布尔；`src/stratix-gateway/mcp/tools/usage.ts:311-326` 只是投影。预估在 `src/app/services/usage-reading.ts:236-240` 被正确排除，非断点。 |

### 为什么 395/357 个测试仍然全绿

测试 harness 在 `src/app/__tests__/task-service.test.ts:408-412` **恒接** `onPullRoundUsage`，恰好遮住了生产漏接；OpenClaw 用例主要验 exec parser。2027-01-02 本调查重跑相关 4 套件，357/357 通过，证明“测试绿”与“生产默认路径已通”不是一回事，而不是推翻上述源码和生产证据。

## 5. 离线最小复现

未打真实模型、未联网；使用生产 adapter/runtime/ledger/aggregator + 内存假进程 + `/tmp` 临时账目录，结束后删除。核心实测输出：

```text
gateway_current:
  session + message；没有 usage/model

full (exit 0):
  message.usage={input:120,output:30,total:150,cached:80}
  done.usage=同一份

cached_only (只有 cacheRead=80):
  message/done 都没有 usage

no_usage:
  message/done 都没有 usage

error_nonzero（CLI 自报 error，exit 1）:
  第一条 error=cli_error，带完整 usage/cached；
  后续 nonzero_exit 不带 usage（task-service 在第一条 error 已收尾）

message_then_nonzero（正常 message 后 exit 1）:
  message 带 usage/model；nonzero_exit 不带 usage/model
```

把每个 terminal event 按 `reportRoundUsage` 的现有字段映射送入临时账，再跑真实聚合，得到：

| 夹具 | 当前/修复后应有语义 | `actual_found` / 读数 |
| --- | --- | --- |
| 完整 usage + done | 应记一条实耗；修复后 gateway 也必须达到此结果 | `true`；本向量按读面公式 input 120 + cached 80 + output 30 = **230** |
| 只有 cached | 三个必需计数不全，usage 整组 unknown；不得拿 cached 伪造成一份实耗 | `false` / 0（0 只是缺省显示） |
| 无 usage | 不调用上报口，不写 0 实耗 | `false` / 0 |
| CLI 自报 error + 非零退出 | 已见 usage 仍应记；第一条 error 带 usage | 修复后 `true` / 230 |
| 正常 message + 非零退出 | 已见 usage 仍应记；当前 runtime 丢失 | 当前 `false`；修复后 `true` / 230 |

注意读面的 `actual_total_tokens` 定义为 input + cached + output（`src/app/services/usage-reading.ts:347-350`），不是照抄 transport 的 `total`；测试向量的 230 与该既有公式一致，不能借本修复改公式或把 cacheWrite 算命中。

## 6. 最小修复 SPEC（必须同批，不做半修）

### 6.1 `src/app/services/cli-transport/adapters/openclaw.ts`

函数：`parseOpenclawOutput`。

- 从已经读出的 `result.meta.agentMeta` 取 `usage / costUsd / model`，复用 `parseOpenclawExecUsage` 的非负有限数、三计数齐全和 cacheRead 校验，不复制第二套字段规则。
- 将得到的 `usageFields` 展开到 message、aborted error、结构化 error；没有这些键时展开为空，旧事件形状逐字不变。
- 只读**网关嵌套位置**。不要把 exec 信封顶层的 model/usage 错当网关字段；现有“exec 形状喂 gateway parser 仍按旧读法”的回归钉保持。
- 同步更新文件头网关形状说明（当前 `src/app/services/cli-transport/adapters/openclaw.ts:16-17` 只写 session/text），写明 usage/model 的真实来源。

测试落点：`src/app/__tests__/cli-transport-openclaw-exec.test.ts` 的“开关关（缺省）”组。

1. 以 §3.4 真实网关形状为输入，session/message 保留，message 带 usage、cached、costUsd、实跑 model。
2. gateway error 带 usage/model；cacheRead 缺席或非法只省 cached；cacheWrite 不进 cached。
3. 只有 cached、缺 input/output/total、无 usage ⇒ 无 usage 键、不报 0。
4. 无 usage/model ⇒ 回执键集与修复前完全一致。

### 6.2 `src/app/services/cli-transport/runtime.ts`

位置：普通非零退出 error 构造（当前 `src/app/services/cli-transport/runtime.ts:3516-3536`）。

- 在该 error 上展开同一个 `usageFields()`，保留最后见到的 usage/costUsd/model；未见到时不新增任何键。
- 不改退出码、deathChain、phase、错误正文和进程终止顺序；CLI 自报 error 已提前收尾的现有优先级不变。
- 更新文件头 `src/app/services/cli-transport/runtime.ts:77-80`“上层今天还不落用量”的旧注释，改为 transport → task-service → 同一 usage 账的现行合同。

测试落点：同一 OpenClaw runtime 测试组。

- 正常 message（含 usage/model）后 exit 1 ⇒ `nonzero_exit` 仍带最后见到的 usage/model/cached。
- 自报 error + exit 1 ⇒ 第一条 error 语义不变，不多记一轮。
- 无 usage + exit 1 ⇒ 与现有 `src/app/__tests__/cli-transport-openclaw-exec.test.ts:1331-1336` 形状一致。

### 6.3 `src/app/services/task-service.ts`

函数：pull 回合内的 `reportRoundUsage` 及 done/error 两个调用点。

- 签名改为接收 `(usage: TransportUsage | undefined, model: string | undefined)`。
- usage 有值且 event.model 有值时，给 `UsageEvent` 增加 `model`；model 缺席就省略键，**绝不拿角色绑定/请求模型兜底**。
- done/error 均传 `event.usage, event.model`；round、at、cachedTokens、异常只记日志等语义不变。
- 更新 `TaskServiceDeps.onPullRoundUsage` 文档（当前 `src/app/services/task-service.ts:3496-3506` 的“pool / model 无源”说法）：event.model 现在是实跑模型来源，pool 仍无源则省略。

测试落点：`src/app/__tests__/task-service.test.ts` 现有“回合上报 token 用量”组。

- done 与 error 各一条：token + cached + model 同值进入上报事件。
- 有 usage 无 model ⇒ token 照记、model 键不存在。
- 无 usage 但有 model ⇒ 仍不上报，不制造 0 实耗。

### 6.4 `src/stratix-gateway/service/task-execution.ts`

函数：`createServiceTaskExecution`。

- import 既有 `createUsageLedger`，在 `createTaskService({...})` 中补：
  `onPullRoundUsage: deps.onPullRoundUsage ?? createUsageLedger({ dataDir, ...logger warn }).append`。
- 显式注入优先且不双写；缺省才使用 `<dataDir>/usage/`。`ServiceTaskExecutionDeps` 已继承该端口，不新增第二份接口或状态。
- 复用 `src/app/services/dispatch-pump-service.ts:784-786` 的 append/no-throw 口径，不改 push。

测试落点：`src/stratix-gateway/service/__tests__/task-execution.test.ts`（可参照同文件持久化接线测试，不只测类型）。

1. 临时 dataDir + pull claim + scripted done（完整 usage/cached/model）→ 跑 `runPullTaskRound` → 当日 JSONL 真有一条非 estimate 事件，值完全一致。
2. 同账加入一条 estimate 后，经真实 reader/aggregator ⇒ 该 task `actual_found=true`，预估不计入 consumption count。
3. 显式注入 `onPullRoundUsage` ⇒ 只进内存观察口，缺省 JSONL 不写，证明不双写。
4. cached-only / 无 usage ⇒ 无非 estimate 事件，`actual_found=false`。

### 6.5 明确不得改什么

- 不改 `docs/MCP-SPEC.md` 和 `stratix_usage_list` 回执形状、聚合公式、分页/过滤语义。
- 不迁移/手改 SQLite，不回填历史 token，不把 98000 预估变成实耗；历史任务保持 `actual_found=false`。
- 不把 cached-only 或“没报”写成 0 实耗；不算 cacheWrite 命中；不猜缺失 total；不拿请求模型冒充实跑模型。
- 不新增第二本账、第二份任务状态、费用字段或新依赖；不把 Eval 自循环用量混进普通任务账。
- 不靠打开 `STRATIX_OPENCLAW_EXEC=1` 回避网关 bug；生产默认形态必须直接修好。

## 7. 合并后真机验收

1. **先验实现门禁**：上述定向 4 套件 + `npm run typecheck` + `npm run typecheck:tests`；再做一次“删除 gateway usageFields / 删除组合根接线”变异，分别必须被新测试杀死。
2. **确认实际服务版本**：部署并重启到修复 commit；journal 仍显示生产网关形态，不能以 exec 测试替代。
3. **跑一条最小只读 OpenClaw pull 任务**：记录 taskId/runId/sessionId。结束后同时看到：
   - journal 一行 `[cli-transport] openclaw 用量 input=… output=… total=…`；
   - 新当日 `<dataDir>/usage/YYYY-MM-DD.jsonl` 有同 taskId、非 estimate 的 `inputTokens/outputTokens`，有 cached 时 `cachedTokens` 同值，有上游 model 时 `model` 同值；
   - OpenClaw `audit_events` 的 run 与 Stratix `task_run_receipts` 可互相对应。
4. **读真实 MCP 面**：`stratix_usage_list`（默认实例，必要时去掉 day 过滤）应 `total.count>0`；该任务的 estimates 条目 `actual_found=true`、`actual_total_tokens>0`，且数值等于同 task 实耗事件的 input+cached+output。98000 预估仍在估计栏，不得计入实耗 count。
5. **失败面验收**：优先用离线受控非零退出做无计费验证；若真机自然发生失败，则检查 error 回合也落同一份实耗，而不是再派一条烧额度的“必败任务”。
6. **历史与旁路**：历史 `task_1798844779602_1` 不得被人为改成 true；push/wake 定向对账与 Eval 自循环测试保持绿，证明没有串账。

## 8. 可观察性保留项

修复后若某轮仍只有预估，应按顺序看三类明确证据，不再笼统写“正常”：

1. 没有 runtime 用量日志 ⇒ 上游/parser 未形成 usage，保留 unknown；
2. 有 runtime 用量日志但无 JSONL ⇒ 查组合根/上报 warn；
3. 有 JSONL 但 MCP 为 false ⇒ 才查 day/instance 过滤和聚合。

这三跳与本文首断点、后续断点一一对应，足以让下一次回归在账面前显形。
