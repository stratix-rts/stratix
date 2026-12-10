# D11 · 副驾事件包 + 「需要你」接入

> SAC 批次 1 · 实现任务 D11 ｜ 分支 `sac/d11-events`（基线 = wave-a 头 `1d88380f`，含 B04 / B05 / FIX2 / FIX3 / B05b / C07）｜ worktree `/home/hotjp/Work/stratix-sac-d11`
> 被测提交：`3f9045c9`（五条门禁在它上面跑；本报告在它之后单独提交）
> 时间：2026-12-10 开工，五条门禁跑完于收尾前（Asia/Shanghai）｜ 运行时 Node `v23.11.1`｜ 合同：`specs/COMMON.md` + 本单 brief
> 铁律：没有切分支、没有 push / PR / merge / amend；CPU 密集命令全部经 `cpu-lock.sh` 串行（每次跑完 exit 0，无残留进程）

## 0. 结论

1. **事件包纯模块落地**（`856759ec`）：`src/core/needs-you/event-packet.ts` —— `buildEventPacket(input, now?)` 拼装
   `CopilotEventPacket`（kind / taskId? / title / reason / context{specExcerpt≤1500 码点, gateSummary?, question?,
   unmatchedReason?, diffStat?} / createdAt），五类来源各一例有用例；jsonl 存档的纯逻辑（500 条滚动、逐行编解码
   带坏行计数、取最近 N 条最新的在前）同文件。
2. **「需要你」统一**（`b1de8dc0`）：needs-you `task_question` 一路的 title / detail 改从事件包拼装（B04 的
   task_question 与 FIX2 的门禁转副驾都挂 `pipeline.question`、进同一类别），**类别键与文案逐字不变**——
   47 条既有 needs-you 用例一字未改全过。
3. **只读读口 + 存档 + 泵出口接线**（`3f9045c9`）：`<dataDir>/copilot-events.jsonl`（只追加，500 条滚动丢弃最旧，
   懒加载、坏行跳过、落盘失败只告警）；泵的 unmatched 出口追加事件包（与 `task.unmatched` 事件同一份去重口径，
   `dispatch-pump-service.ts:680`）；`readCopilotEvents` 读口（`governance.ts:609`，available / not_available /
   unavailable 三态如实报，limit 缺省 50、最新的在前）。
4. **五条门禁在 `3f9045c9` 上全绿**（§4 真实输出尾部）：typecheck ×3 exit 0；eslint 5 个改动的源码文件 0 错 0 警；
   定向（brief 点名的 `npx jest src/core/needs-you src/app/__tests__ src/architecture --runInBand`）185 套 2561 条全过，
   另补跑 needs-you-summary + 全 gateway 1148 条全过；全量 jest 583 套 10021 条 0 失败（19 skipped，与基线相同）；
   `git diff --check origin/master..HEAD` 无输出。
5. **与 brief 的三处现实偏差**（§2）：写范围点名的 `review-service.ts` 不存在、`pipeline-service.ts` 里没有
   「叫副驾」出口（仓库也没有评审机制，`request_changes` 全库 0 处）；门禁转副驾 / 阻塞提问 / 回合收尾三个真出口
   都在写范围外的 `delivery-gate-service.ts` 与 `task-service.ts`，**本片没动**，接法在 `docs/SAC-EVENTS.md` §4
   逐个标了文件:行号；`GET /api/copilot-events` 的路由挂载留给集成者（F-18 同款处境），数据面
   `readCopilotEvents` + 存档 `list` 已就绪。

## 1. 做了什么（按提交）

| 提交 | 内容 | 文件 |
|------|------|------|
| `856759ec` | ① 事件包纯模块 + 用例（五类各一例、1500 码点截断不切坏代理对、可选键缺省不出现键、滚动丢弃、编解码容错、快照式全形断言） | `src/core/needs-you/event-packet.ts`（新建）、`src/core/needs-you/__tests__/event-packet.test.ts`（新建，14 条）、`src/core/needs-you/index.ts`（+5，追加转出） |
| `b1de8dc0` | ② needs-you `task_question` 一路改从 `buildEventPacket` 拼装（title / detail 逐字不变，`questionDrafts` 增加 `now` 入参取包的 createdAt） | `src/core/needs-you/needs-you-summary.ts` |
| `3f9045c9` | ③ 存档落盘件 + 泵 unmatched 出口 + 读口 + 用例 | `src/app/services/dispatch-pump-service.ts`（`createNodeCopilotEventArchive`：365、出口：680、选项：`copilotEvents?`）、`src/app/__tests__/dispatch-pump-service.test.ts`（+6 条）、`src/stratix-gateway/mcp/tools/governance.ts`（`readCopilotEvents`：609）、`src/stratix-gateway/mcp/__tests__/governance.test.ts`（+3 条） |
| （本条） | 文档：事件包的形状 / 存档 / 读口 / 出口接线现状 | `docs/SAC-EVENTS.md`（新建）、`reports/sac/D11-events.md`（本文件） |

相对基线 3 个功能提交共 7 个文件（源码 5、测试 3 —— 两个测试文件是追加式，一个新建）；共享文件一个没动
（`server.ts` / `envelope.ts` / `types.ts` / `context.ts` / MCP-SPEC 全没碰：没有加 MCP 工具，工具总数仍是 42）。

## 2. 与 brief 的偏差与取舍

1. **写范围点名的三个服务文件，只有一个有真出口。** `review-service.ts` 不存在（brief 自己写了「若存在」）；
   `pipeline-service.ts` 是 task_051 的串行站链编排器，全文没有「叫副驾」出口；仓库里 `request_changes` /
   评审通道整体不存在（grep 全库 0 处非注释命中）。所以五类里 `review_changes_overflow` 只立了 kind 与拼装
   （有用例），没有生产出口 —— 这是「kind 先立、出口由后续切片接」，不是缺口被藏起来。
2. **门禁两轮未过 / 阻塞提问 / 回合结束没有交付，三个真出口都在写范围外的文件里**
   （`delivery-gate-service.ts:512` 的 `needs_copilot` 返回、`task-service.ts` 的 `askPullTaskQuestion` 阻塞分支与
   `endPullTaskRound` 收尾）。铁律「只动写范围里的文件」优先于 ②③ 的「出口改走事件包」，三处原样未动；
   每处的接法（一行 `archive.append(buildEventPacket(...))`）在 `docs/SAC-EVENTS.md` §4 标了文件:行号，
   集成者（或下一片把这几个文件放进写范围时）照抄即可。COMMON「遇到歧义按最一致的解释继续做」——
   这里最一致的解释是：拼装器与存档先立住，出口接线是纯追加的一行，谁拿到写范围谁接。
3. **`GET /api/copilot-events` 路由没挂。** 路由文件（`src/stratix-gateway/api/routes/**`）与挂载点
   （`src/stratix-gateway/index.ts`）都不在写范围。数据面已就绪：`readCopilotEvents`（governance.ts，与
   `readNeedsYou` 同一款「HTTP 数据面」先例）+ 存档 `list`；挂载一行写在 `docs/SAC-EVENTS.md` §3。
   也没加 MCP 查询工具：生产端口接不上（组合根在写范围外），加了只是永远 `not_available` 的假读口。
4. **② 的落点解释。** brief 写「现有 task_question（B04）与 needs_copilot（FIX2）的出口改从事件包生成」。
   真出口（B04 的 `stratix_task_question`、FIX2 通道的 delivery-gate）在写范围外，能动的「出口」是 needs-you
   的投影（`questionDrafts`）—— 它现在从事件包取 title / reason（= detail），文案逐字等于 B04 钉住的原文。
   needs_copilot（门禁转副驾）本就把提问挂进 `pipeline.question`，与 worker 提问共用这一路投影，
   所以一份拼装器覆盖两条出口；类别键 `task_question` 不变，事件包不是新类别。
5. **存档的 node 实现落在泵服务文件里**（`dispatch-pump-service.ts`，`createNodeCopilotEventArchive`）。
   写范围没有给 persistence 文件；core 放不下（LAW-2：core 禁 IO），app 层在写范围内的只有三个服务文件，
   其中只有泵既带 `dataDir` 又有 fs 先例（leader 租约件）。集成者搬家时把这一个函数挪进 `persistence/` 即可，
   core 纯逻辑与读口都不用动。
6. **「只追加」与「滚动丢弃」的落法。** 纯 append 删不掉最旧行：未满 500 条走 `appendFileSync`（真追加）；
   真要挤掉旧条目时才同目录临时文件 + rename 整档重写（不留半截档）。事件被去重与异常路径兜底，
   重写极少发生、量级有界（≤ 500 行小 JSON）。用例把两种路径都钉住了。
7. **泵的写档口径**：与 `task.unmatched` 事件同一份去重签名（`reason|blocks`）—— 只在新记一条事件时追加一份包。
   注意 UnmatchedReason 是粗词：登记表清空时 reason 仍是 `tier`、变的是 blocks（`no_worker`），签名变 ⇒
   再追加一份包（用例按此钉住，`detail` / reason 文本随之不同）。
8. **存档实例归属**：泵选项 `copilotEvents?` 可注入替身（缺省落盘件）；组合根要接读口时，建一个
   `createNodeCopilotEventArchive({ dataDir })` 同时递给泵（写）与 `readCopilotEvents`（读）。

## 3. 测试

没有删用例、没有 `.skip` / `.only`、没有放宽断言；改动的既有文件只做了追加（泵测试的 harness 增加
`copilotEvents` 注入项为纯新增字段，既有用例一字未改）。

| 文件 | 条数变化 | 钉住什么 |
|------|----------|----------|
| `src/core/needs-you/__tests__/event-packet.test.ts` | 新建 14 条 | 五类各一例全形断言（④ 快照）、1500 码点截断含增补平面字符边界、可选键缺省无键、task_question reason 逐字句（② 的钉子）、滚动 500、编解码往返、坏行计数、latest 方向与收幅 |
| `src/app/__tests__/dispatch-pump-service.test.ts` | 26 → 29（+3 describe / 6 条） | unmatched 出口追加（懒加载不空付 IO、去重不重复追加、签名变再追加）、替身注入、落盘件：懒加载 / 追加 / list / 满档重写 / 坏行 / 落盘失败只告警不抛 |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | 15 → 18（+3 条） | 读口三态：not_available / available（最新在前、limit 原样带出）/ unavailable（读失败不吞） |
| `src/core/__tests__/needs-you-summary.test.ts` | 47 条不变、一字未改 | ② 的文案逐字不变由它背书 |

## 4. 五条门禁（真实输出尾部）

被测提交 `3f9045c9`，工作区干净（门禁跑在报告提交之前）。全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh`
串行，一条跑完才跑下一条；每条 npm / npx 前 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v` = `v23.11.1`。

**门禁 1 · typecheck ×3** — exit 0 / 0 / 0（`error TS` 0 行；task-engine 清单 fingerprint `40d9154e…c4bf` 三份一致）。

**门禁 2 · eslint（只列 5 个改动的源码文件，不含 `__tests__`）**

```
npx eslint src/core/needs-you/event-packet.ts src/core/needs-you/needs-you-summary.ts \
  src/core/needs-you/index.ts src/app/services/dispatch-pump-service.ts \
  src/stratix-gateway/mcp/tools/governance.ts
（命令本身没有输出：0 错 0 警，rc=0）
```

**门禁 3 · 定向 jest（brief 点名）与补充定向**

```
[A] rc=0 :: npx jest src/core/needs-you src/app/__tests__ src/architecture --runInBand
    Test Suites: 185 passed, 185 total
    Tests:       2561 passed, 2561 total
    Snapshots:   0 total
    Time:        82.379 s
[B] rc=0 :: npx jest src/core/__tests__/needs-you-summary.test.ts src/stratix-gateway --runInBand
    Tests:       1148 passed, 1148 total
    Time:        21.58 s
```

**门禁 4 · 全量 `npx jest --maxWorkers=4`**

```
Test Suites: 1 skipped, 583 passed, 583 of 584 total
Tests:       19 skipped, 10021 passed, 10040 total
Snapshots:   0 total
Time:        57.355 s
Ran all test suites.
```

输出里以 `FAIL` 开头的行：0 条。

**门禁 5 · `git -C /home/hotjp/Work/stratix-sac-d11 diff --check origin/master..HEAD`**

```
（命令本身没有输出，rc=0）
```

## 5. 给集成者的提示

1. **接线的全部清单在 `docs/SAC-EVENTS.md` §4**（三个真出口各一行 `archive.append(...)`，标了文件:行号）＋ §3
   （`GET /api/copilot-events` 挂载一行）。核心原则：组合根建**一个**存档实例，写侧（泵与未来的三个出口）与
   读侧共用。
2. **没有加 MCP 工具、没有改任何共享文件**：工具总数 42 不变，`MCP-SPEC` 无新节，注册表断言无需跟。
   后续要加 `stratix_copilot_events` 查询工具的话，注意 INT 报告 §2 的让号原则与件数断言（42 → 43）。
3. **`needs-you` 的类别键一个没动**（六类原样，HUD / `governance.ts` 的穷举表无需跟）；`NeedsYouSummary`
   的消费方零感知。
4. **泵现在每记一条 unmatched 就写一行 jsonl**（去重后 rare；满 500 才整档重写）。数据目录只读或磁盘满时
   只告警不拦泵 —— 别把它当任务调度的可靠性依赖，它是旁路观测面。
5. **`questionDrafts` 现在多一个 `now` 入参**（模块内私有函数，外部无感）；`event-packet.ts` 的
   `taskQuestionReason` 是 task_question 文案的唯一拼装点 —— 改话术只改那一处。

## 6. 没做的事

- 三个真出口（门禁转副驾 / worker 阻塞提问 / 回合结束没有交付）的写档接线：文件在写范围外（§2 第 2 条）。
- 评审通道（`review_changes_overflow` 的生产出口）：机制本身不存在。
- `GET /api/copilot-events` 的路由挂载与 MCP 查询工具：挂载点 / 组合根在写范围外（§2 第 3 条）。
- 事件包没有进「需要你」HUD / `stratix_copilot_status` 的新段：事件包是独立观测面，收件箱照旧读实体
  （投给副驾看「现在谁在等」，事件包给「刚发生了什么」）—— 合并成一段是产品决策，本片不替。
- 事件包的会话投递（把包真的塞给短命新会话，DESIGN §12 的后半句）：那是副驾执行环的事，本片只有包与读口。
- 没有在真实 gateway 上起服务验证：全部验证是单测 + 架构守卫。
- 没有改 `docs/rubric/` 下的任何文件；禁改清单（dispatch-policy / labels / capability / core/task / core/pipeline /
  非 governance 的 mcp 文件 / DDL）一个都没动。
