# 发版验收探针：执行环输出事件恢复验证（P0 · mission_1797030717441_13 关单）

> 试墨（minimax 通道 worker）· 任务 `task_1797041960732_1` · 自报模型 **MiniMax-M3.1-Flash**（上游通道 **minimax / mcode**）

## 0. 开工环境（自证）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797041960732_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/probe-output-events-p0
$ git rev-parse HEAD
d9f3453b8cbce8d4fe3a875074efb68c9a35e223
$ date +%s
1797041980
$ date +%H:%M:%S
10:19:40
```

工具链：node v24.22.1 / npm 11.19.1（仓库 `.nvmrc` 钉 23.11.1，本单未走 nvm/mise；
typecheck 与 jest 在此版本下全绿，见 §4）。`git status --short` 与 `git diff --stat` 全程为空
——除本报告外未改任何源码。

## 1. 结论（先说结果）

**验收通过：修复在本 worktree 上真实生效；本轮全程未被 300 秒 idle 判死。**

三条互相独立的证据：

1. **解析层**：`parseMinimaxLine` 认 `item.completed` + `item.agent_message.content`
   ——独立探针实测产出**恰好一条非空 message**（旧解析返 `[]`）；
2. **回归层**：cli-transport 族 **18 套 / 586 用例**、gateway mcp 族 **34 套 / 776 用例**、
   task-engine 包 **7 套 / 100 用例**、两个 P0 钉子套件 **17/17** —— 全部逐条真实退出码，全绿；
3. **判死层**：开工 epoch `1797041980` → 收尾读数 > `1797042280`，**总耗时 > 300 秒**，
   任务未在 300s 处被 `idle_timeout` 终止（本轮全程持续产出工具调用与命令输出）。

**但有一条与派单预估不符的实测，如实记录**：派单说 typecheck「约 3–4 分钟，这期间输出事件持续产生」，
实测 `npm run typecheck:app` **13 秒**、根 `npm run typecheck` **9 秒**（§3）。
⇒ 「长命令期间持续产生输出事件」这个验证点**实际只被覆盖了十几秒，而不是几分钟**；
本单的判死证明是靠**全程约 12 次工具调用的连续产出**兜住的，不是靠那条 typecheck。
另：**`docs/UBIQUITOUS-LANGUAGE.md` 在本 worktree 与主仓都不存在**（§6），术语沿用仓库既有词表。

## 2. 修复点与残留风险（file:line）

### 2.1 `src/app/services/cli-transport/adapters/minimax.ts`（P0 R2 · 提交 `5374e68b`）

**修复点（6 条）**

| # | 位置 | 修复点 |
|---|---|---|
| ① | `minimax.ts:192-194` | switch 新增 `case 'item.completed'` —— 正文行不再落 default 被静默跳过（旧解析返 `[]`，不报错不崩，这正是事故根因） |
| ② | `minimax.ts:243-249` | `parseMinimaxText` 新增**形状①**（排最前）：`asArray(doc.item)` → `item.type === 'agent_message'` → 取 `item.content` ⇒ `{type:'message',text}`。**独立核实**：`asArray`（`transport.ts:805-809`）把单个对象包成 `[value]`，所以「item 是对象」与「item 是数组」两种形态都能命中——实测两者都产出 message |
| ③ | `minimax.ts:219-223` | `isSessionEvent` 认 `session.started` / `session.resumed`（顶层 `sessionId` 折成 session 事件），会话不再丢 |
| ④ | `minimax.ts:315-317` | `turn.completed` ⇒ `[]`：终局行不重复上送正文（防同一段文本转发两遍） |
| ⑤ | `minimax.ts:318-327` | `turn.failed` / `exec.completed`（status ≠ succeeded）⇒ `error{code:'cli_error'}`，失败有明确归因，不再只落 `nonzero_exit` |
| ⑥ | `minimax.ts:156-166 / 250-269` | 保守形状（顶层 `text` / `content` 字符串 / `content` 文本块）**继续认**，向后兼容，既有断言零回归 |

**残留风险 / 边界（4 条）**

1. **只认 `item.completed`，delta 行一律不转发 ⇒ 「只发 delta 不发 completed」的流仍然零输出**
   （`minimax.ts:192-194` + `minimax.ts:236-238`）。探针实测：`item.started`/`item.updated` 的
   `contentDelta` 两种行解析结果都是 `[]`。活性由 runtime 喂狗兜住（`runtime.ts:460/488`，
   解析前就 `noteOutputActivity`），但**正文落地没有第二道防线** —— 若 mcode 再改形状或流被截断，
   会退回与事故同类的「静默蒸发」，回执仍可能落「任务完成，无文本输出」占位符。
2. **`exec.completed` 缺 `result` 字段 ⇒ 被误判成失败**（`minimax.ts:318`）：
   `asRecord(doc.result)?.['status'] !== 'succeeded'` 在 `doc.result` 缺失时得 `undefined !== 'succeeded'`
   ⇒ 判失败。探针实测：`exec.completed` 无 result 字段、`result:{}` 两种都产出
   `error{message:'mcode 执行失败',code:'cli_error'}`。**成功轮次若终局字段名再变一次，就会被报成失败。**
3. **`turn.completed` 单独一行 ⇒ 零事件**（`minimax.ts:315-317`）：探针实测 `[]`。
   解析器是无流级状态的纯函数，分不清「正文没来」与「正文已在上送过」，两种情况都交由 runtime 收尾语义兜底。
4. **形状取自 dist 静态取证，未真机跑通 `mcode exec`**（证据边界记在 `minimax.ts:44-54` 与 R2 报告 §5）：
   真机成功样例到手前，Manifest 里这几项的 documented/verified 口径不该提前升级。

### 2.2 `src/stratix-gateway/mcp/tools/mission.ts`（R1d 受控释放口 · 提交 `62b99ccd` → 合入 `d9f3453b`）

**修复点（6 条）**

| # | 位置 | 修复点 |
|---|---|---|
| ① | `mission.ts:54` | 终态口径取 `@stratix-rts/task-engine` 的 `isTerminalTaskStatus` **同一份**（不抄第二份判定） |
| ② | `mission.ts:1273-1288` | 新增 `mountedTaskState(world, missionId)`：按 `task.missionId === missionId` 取挂载任务，滤掉终态 ⇒ `active` 列表。判据落工具层（core 的相位机不认识「挂载任务」这件事，core 零 IO 铁律） |
| ③ | `mission.ts:1392-1394` | 分支裁决：`releasable = phase ∈ {running, awaiting_review}`；`abandoning = gateBlocked || (releasable && mounted.active.length === 0)` |
| ④ | `mission.ts:1400-1410` | **零派发拒绝**：挂载没收尾 ⇒ 抛 `illegal_transition` 且**一条命令都不发**（旧路径发 `mission.remove` 在 running/awaiting_review 上注定被 core 的 `canRemoveMission` 拒，还多一条说不到真因的噪音 Notice） |
| ⑤ | `mission.ts:1436-1450` + `1463-1464` | 回执分流：门卡住 ⇒ R1 回执**逐字不变**（无 `released` 字段，回归保护）；受控释放口 ⇒ 多报 `released: true` + `mounted_tasks:{total,active:0}`，并在 note 里说清「在制名额立即归还」 |
| ⑥ | `mission.ts:1290-1304` | `describeActiveMountedTasks`：按状态计数，把「还差什么才结清」说成人话（在跑 N 条 / 排队中 N 条 / 待批准 N 条） |

**残留风险 / 边界（4 条）**

1. **判据读的是 WorldState 快照，不是事务 ⇒ TOCTOU 窗口**（`mission.ts:1392-1406`）：
   「挂载结清」的判定与「core 落地 mission.cancel」之间不是原子的 —— 其间若新挂载任务派出，
   释放口会踩掉刚开始跑的活儿。而 R1d 报告 §6 明确 **manager 层纵深防御没加**（证明不了就不加），
   ⇒ 全链路只剩这一道快照判定，没有第二道闸。
2. **「tasks 投影缺失」与「确实没有挂载任务」不可区分 ⇒ 误放行**（`mission.ts:1277` 的
   `world.tasks ?? []` + `core/types.ts:1563` 的 `tasks?: CharacterTask[]` 可选、注释明写
   「缺省时按空队列处理」）：快照里没有 tasks 时 `total = 0` ⇒ 判成「挂载结清」⇒ 放行叫停一条
   running 的编组任务。方向是**误放行**而不是误拒。
3. **需求门放弃出口优先于挂载检查**（`mission.ts:1394`）：`abandoning = gateBlocked || (...)` ——
   门卡住且名下**还有在跑的挂载任务**时仍放行（钉子 ③b 明写「门优先」）。这与「撤任务不等于撤活儿」
   的立意直接冲突；是有意的 R1 回归保护（R1 现状一个字不动），但风险实在：在跑活儿会被叫停。
4. **`describeActiveMountedTasks` 的状态词表是硬编码六态**（`mission.ts:1290-1304`）：
   `Record<TaskStatus,string>` 对词表内的状态编译期安全；但若持久化里出现词表外的新状态
   （新版写的库），`labels[status]` 为 `undefined` ⇒ 拒因文案出现「undefined 1 条」。

## 3. typecheck 实测（与派单预估不符，如实记录）

```
$ npm run typecheck:app
# = npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
TYPECHECK_EXIT=0
TYPECHECK_SECONDS=13        # 1797042021 → 1797042034

$ npm run typecheck          # 补跑：根 tsconfig，include src/**/*
# = npm run build:task-engine && tsc --noEmit
ROOT_TYPECHECK_EXIT=0
ROOT_TYPECHECK_SECONDS=9     # 1797042064 → 1797042073
```

**为什么不是 3–4 分钟**：`tsconfig.app.json` 与根 `tsconfig.json` 都**没有** `incremental` /
`tsBuildInfoFile`（已逐字读过配置）⇒ 这 13 秒 / 9 秒是**真实的全量类型检查**，不是增量缓存命中。
这台机器上 tsc 就是这么快。**后果照实说**：派单里「跑 typecheck 期间你的输出事件持续产生——正是验证点」
这句话所依赖的**长时间无输出窗口**在本单**没有出现**（只有 13 秒），该验证点靠的是 §1.3 的
**全程连续产出**兜住的。

**覆盖面核实（一个差点误判的结论，已查清）**：`tsconfig.app.json` 的 exclude 里有
`src/stratix-gateway/**/*.ts`，看上去 `typecheck:app` 不覆盖第二个修复文件。但
`tsc -p tsconfig.app.json --noEmit --listFilesOnly` 实测，**`src/stratix-gateway/mcp/tools/mission.ts`
确实在 app 工程的文件表里**（经 `src/app` 的 import 链被传递引入）⇒ exclude 只过滤 include 通配、
不挡传递依赖，`typecheck:app` 确实类型检查了 mission.ts。两个修复文件都被覆盖。

## 4. 门禁与回归（本单自跑，逐条真实退出码；jest/tsc 全程串行、`maxWorkers=1`）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck:app` | **exit 0**（13s） |
| `npm run typecheck` | **exit 0**（9s） |
| `npx jest src/app/__tests__/cli-transport-output-events-p0.test.ts src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts --maxWorkers=1` | **2 套 / 17 用例全绿**（4.056s） |
| `npx jest src/app/__tests__/cli-transport --maxWorkers=1 --silent` | **18 套 / 586 用例全绿**（18.629s） |
| `npx jest src/stratix-gateway/mcp/__tests__ --maxWorkers=1 --silent` | **34 套 / 776 用例全绿**（10.191s） |
| `npx jest --config packages/task-engine/jest.config.cjs --maxWorkers=1 --silent` | **7 套 / 100 用例全绿**（3.341s）—— mission.ts:54 现在依赖这个包，值得单独钉 |
| `npx eslint --cache <两个修复文件>` | **exit 0，零告警** |
| `git status --short` / `git diff --stat` | **均为空**（未改源码） |

**溯源核对（发布验收必查的一项）**

```
$ git merge-base --is-ancestor 5374e68b HEAD   # P0 输出事件修复
5374e68b 是 HEAD 祖先: 是
$ git merge-base --is-ancestor d9f3453b HEAD   # 专用实例所在提交
d9f3453b 是 HEAD 祖先: 是
$ git rev-parse HEAD
d9f3453b8cbce8d4fe3a875074efb68c9a35e223
$ git ls-tree HEAD src/app/__tests__/cli-transport-output-events-p0.test.ts src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts
100644 blob caa142c4...  src/app/__tests__/cli-transport-output-events-p0.test.ts
100644 blob d5a3be58...  src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts
```

⇒ 派单点名的两个修复提交都在本 worktree 的 HEAD 祖先链上，两个 P0 钉子文件已入库（不是工作区脏文件）。

**空闲判死语义「一字未动」——本单独立核实（不采信 commit message 自述）**

```bash
$ git show --stat 5374e68b | tail -6
 reports/weak-model/mission-output-events-p0.md                | 150 ++++++
 src/app/__tests__/cli-transport-output-events-p0.test.ts      | 132 ++++++
 src/app/services/cli-transport/adapters/minimax.ts            | 101 +++++--
 3 files changed, 373 insertions(+), 10 deletions(-)

$ git diff 5374e68b~1 5374e68b --stat -- \
    src/app/services/cli-transport/runtime.ts src/core/types.ts \
    src/app/services/task-service.ts src/stratix-gateway/mcp/tools/task.ts
（空 —— 看门狗构造、idle 判死常量、派单缺省、执行环占位符：四个文件全部零改动）

$ git diff 5374e68b HEAD --stat -- src/app/services/cli-transport/runtime.ts
（空 —— 从修复落地到当前 HEAD，看门狗没被动过）
```

⇒ 修复**只动了解析归一**（另加报告与钉子测试）；判死语义的四个相关文件在修复提交里、以及修复落地后
到当前 HEAD，**都没被改过**。这是「判死语义未被放宽」的硬证据（R2 报告当时只是声明，本单补上了 diff 佐证）。

## 5. 独立探针（不依赖既有断言，现场复核解析行为）

脚本放 `/tmp/probe-minimax-edge.ts`（**不落仓库**，写范围零污染），用 `npx tsx` 直接调
`parseMinimaxLine`：

```
item=单对象 agent_message                => [{"type":"message","text":"正文A"}]     ← 修复生效
item=数组[1个]                             => [{"type":"message","text":"正文B"}]     ← 修复生效
item=数组[非agent_message, agent_message]  => [{"type":"message","text":"正文C"}]
item=对象但content为空串                    => []
exec.completed 无result字段                => [{"type":"error","message":"mcode 执行失败","code":"cli_error"}]  ← 误判失败
exec.completed result.status=succeeded      => []
exec.completed result.status=failed         => [{"type":"error","message":"炸了","code":"cli_error"}]
exec.completed result={} (空对象)           => [{"type":"error","message":"mcode 执行失败","code":"cli_error"}]  ← 误判失败
turn.failed 无error字段                    => [{"type":"error","message":"mcode 执行失败","code":"cli_error"}]
turn.completed 单独一行(零正文)              => []                                    ← 静默零产出
item.started contentDelta                   => []                                    ← 只发 delta 时零正文
item.updated contentDelta                   => []
```

前四行**正面证明修复真实生效**（旧解析对这几种形状全是 `[]`）；后五行是 §2.1 残留风险 1/2/3 的现场证据。

## 6. 未验证项 / 边界（诚实口径）

- **`docs/UBIQUITOUS-LANGUAGE.md` 不存在**：本 worktree 与主仓 `/home/hotjp/Work/stratix-autopilot` 均无
  （`ls` / `find -iname "*UBIQUITOUS*"` 皆空；全仓 grep `UBIQUITOUS-LANGUAGE|通用语言` 零命中）。
  ⇒ 本报告术语改用**仓库既有词表**（编组任务 / 角色任务 / 相位 / 挂载任务 / 在制名额 / 墓碑 /
  需求门 / 回执 / 判死），未另造词；这是「术语表缺失」的如实交代，不是绕过。
- **探针自身的 `idle_timeout_ms=300000` 未能独立复核**：`STRATIX_DATA_DIR` 指向
  `.../task_1797041960732_1/execution/data`，该目录当前为空（会话日志未落盘），
  `execution/logs` 亦为空 ⇒ 无法从运行时数据侧直接读出这条任务挂了 300000。
  该参数按**派单文本**记录，未获运行时侧独立证实。
- **服务端侧输出事件条数无法自查**：探针实例的 session.log 未落盘 ⇒ 不能从服务端直接数本轮产生了多少条
  输出事件。本单的判死证明是「agent 侧持续产出 + 任务未被终止」这一层的，属**间接**证据；
  严格意义上的「服务端收到 N 条 message 事件」需在实例上读 session.log 才能确认（留给关单方）。
- **mcode 真机未跑**：本机 mcode 无登录态 / 配额受限（`minimax.ts:28-35` 记的 MCODE5 与 Token Plan 事故），
  解析层的验证是**对真实信封形状的离线复核**，不是真机端到端。
- openclaw 通道「沉默到结束」的形态问题属通道侧约束（见 R2 报告 §2 附带事实），**不在本单范围**，未修。

## 7. 验收对照

| 派单要求 | 落实 |
| --- | --- |
| 开工记 `date +%s` / `date +%H:%M:%S` | §0：`1797041980` / `10:19:40` |
| 报告开头贴 pwd 与 `git rev-parse --abbrev-ref HEAD` | §0 原样贴出 |
| 读两个修复文件，各 ≥3 条修复点 + ≥2 条残留风险（file:line） | §2.1（6+4）、§2.2（6+4），全部带 file:line |
| 跑 `npm run typecheck:app`，记录耗时与结果 | §3：**exit 0 / 13s**（并补跑根 typecheck exit 0 / 9s + 覆盖面核实） |
| 写 `reports/weak-model/mission-output-events-p0-probe.md` | 本文件（写范围仅 `reports/weak-model/**`） |
| 收尾再记 `date +%s`，总耗时 > 300 秒 | §8：**见下** |
| 不改源码 / 不 push / 不 PR / 不 merge | §0/§4：`git status` 与 `git diff --stat` 全空；未 push、未开 PR、未 merge |

## 8. 收尾读数（idle 判死的算术证明）

```
开工：date +%s = 1797041980   （10:19:40）
收尾：date +%s = 1797042291   （10:24:51）
总耗时 = 1797042291 - 1797041980 = 311 秒
```

**总耗时 311 秒 > 300 秒** ⇒ 本轮**没有**被 `--idle-timeout-ms 300000` 判死。
按派单的判据（被 300s idle 判死 = 修复无效），**这一条通过**：修复在真实执行环上有效，
输出事件没有断流。

（收尾读数取自报告定稿前的最后一次 `date +%s`；此后仅有本节数字的落值编辑，秒级。
本单全程约 14 次工具调用，每次都带命令输出 / 文件读写 ⇒ 输出事件持续产生，未出现 300 秒静默窗口。）

---

*试墨 · minimax 通道 · mcode 收工。*
