# REQUIREMENT-GATE —— 需求门：问初把关，机制记账

> 状态：**R1 + R2 已落地**（2026-12-08，`mission_1796617749310_16`）：需求门账本（登记 + 裁定事件、裁定协议的解析与裁决）、
> core `MissionManager` 的关单守门端口，以及账本在任务收尾 / MCP 拆解登记 / 人工关单拦截 / 副驾摘要 / gateway 装配五处的接线。
> ⚠️ MCP 面的两枚拒绝暂借既有错误码报出（见「已知边界」）。
> 依据：门禁里补两道需求门，由角色「问初」（需求守门）把关 —— 问初的判断由 agent 做，
> 但「门过没过」必须由**机制**记账与把关，不能靠 agent 自觉。

## 两道门是什么

| 门 | kind | 什么时候 | 问初交什么 | 没过的后果 |
|---|---|---|---|---|
| G0 需求澄清 | `requirement-clarify` | 开工前 | 把原始需求转述成可判定的问题清单；有歧义就先问，不替用户猜 | 还有待答问题 ⇒ 门停在 `awaiting_answers` |
| G6 需求对照 | `requirement-match` | 交付后 | 拿原始需求逐条对照最终产出 | 答非所问 ⇒ 打回并写明差距（`rejected`） |

两道门各是一条账本记录（`missionId` + `kind`），一条任务可以同时挂两道门。

## 问初的交付协议

问初把裁定写成交付文本里的一个**围栏代码块**，机制从文本里解析：

- 起始行：行首允许 ≤3 个空格、三个及以上反引号，后跟恰好等于门名的 info string（`requirement-clarify` / `requirement-match`；
  首尾空白忽略、大小写不敏感；拼写错的如 `requirement-clarive` 不算）。结束行：同样数量或更多反引号的行。
- 文本里有多个同名块时取**最后一个**；前后别的代码块（如 ```` ```json ````）不受影响。
- 没有结束行的围栏开到文末，仍算「最后一个块」（交付被截断时不退回前一个完整的块 —— 那正是这道门要防的事）。
- 块正文（去掉首尾空行）必须是 JSON 对象，超过 20 000 码点按「没有可解析的块」处理。
- `version` 缺省按 1，出现且不是 1 ⇒ 整单无效；`gate` 可省略，出现且与本门不符 ⇒ 整单无效。
- 文字清洗：必须是字符串，trim 后按码点截到 400；结果为空视为缺省。
- id 清洗：符合 `^[A-Za-z0-9_.:-]{1,32}$` 的原样保留，否则按序号重生成 `q1`、`q2`…（避开已被占用的 id）。
- checklist / questions / items 各自最多 20 条（多出的只留前 20 条有效项）。

### 澄清单：```` ```requirement-clarify ````

| 字段 | 必填 | 含义 |
|---|---|---|
| `version` | 否 | 协议版本，当前 `1` |
| `gate` | 否 | 固定 `requirement-clarify` |
| `restatement` | **是** | 对原始需求的转述（空 ⇒ 整单无效） |
| `checklist` | **是** | 转述出来的可判定清单，至少 1 条有效项（`question` 非空） |
| `checklist[].id` | 否 | 条目 id（非法自动重生成） |
| `checklist[].question` | **是** | 要判定的那一条问题 |
| `checklist[].evidence` | 否 | 判定依据（文件、行号、命令输出摘要） |
| `questions` | 否 | 有歧义、需要人回答的问题；缺省 `[]`（= 没有歧义） |
| `questions[].id` | 否 | 问题 id |
| `questions[].ask` | **是** | 问什么 |
| `questions[].to` | 否 | 问谁，缺省 `owner` |

````
```requirement-clarify
{
  "version": 1,
  "gate": "requirement-clarify",
  "restatement": "把缺口账本接进 MCP 拒绝口，未知工具也要记",
  "checklist": [
    { "id": "c1", "question": "MCP tools/call 的失败信封是否入账", "evidence": "src/stratix-gateway/mcp/server.ts" },
    { "id": "c2", "question": "未知工具名是否原样记录", "evidence": "GAP-LEDGER.md「记什么」" }
  ],
  "questions": [
    { "id": "a1", "ask": "stdio 宿主没有账本存储时，是跳过还是报错？", "to": "owner" }
  ]
}
```
````

`questions` 非空 ⇒ 门停在 `awaiting_answers`，每个问题进账本的 `questions`（格式 `「<id>：<ask>（问 <to>）」`）；
为空 ⇒ `passed`。

### 对照单：```` ```requirement-match ````

| 字段 | 必填 | 含义 |
|---|---|---|
| `version` | 否 | 协议版本，当前 `1` |
| `gate` | 否 | 固定 `requirement-match` |
| `items` | **是** | 逐条对照，至少 1 条有效项（`verdict` 是 `pass` / `fail`，其余丢弃） |
| `items[].id` | 否 | 条目 id（非法自动重生成） |
| `items[].verdict` | **是** | `pass` / `fail` |
| `items[].expected` | 否 | 原始需求要求什么 |
| `items[].actual` | 否 | 最终产出实际是什么 |
| `items[].evidence` | 否 | 证据 |
| `conclusion` | **是** | `pass` / `reject` |
| `gaps` | 否 | 结论为 `reject` 时补充的差距说明；缺省 `[]` |

````
```requirement-match
{
  "version": 1,
  "gate": "requirement-match",
  "items": [
    { "id": "i1", "verdict": "pass", "expected": "失败信封入账", "actual": "失败信封入账", "evidence": "验收命令全绿" },
    { "id": "i2", "verdict": "fail", "expected": "未知工具名原样记录", "actual": "记成了 <unknown>" }
  ],
  "conclusion": "reject",
  "gaps": ["未知工具名这条没做"]
}
```
````

每个 `fail` 项生成一条差距：`[<id>] 期望「<expected>」实际「<actual>」`（证据非空时追加 `（证据：<evidence>）`；
期望与实际都为空时退用 `evidence`，仍为空写 `未写明差距`）。

## 裁决（`decideRequirementGate`）

| 门 | 交付内容 | 裁决 | 检查点备注 |
|---|---|---|---|
| G0 | 没有可解析的澄清单 | `malformed` | `[需求门·G0 需求澄清] 交付里没有可解析的需求澄清单（需要 ```requirement-clarify 代码块）` |
| G0 | `questions` 为空 | `passed` | 无 |
| G0 | `questions` 非空 | `awaiting_answers` | `[需求门·G0 待答] <问题1>；<问题2>` |
| G6 | 没有可解析的对照单 | `malformed` | `[需求门·G6 需求对照] 交付里没有可解析的需求对照单（需要 ```requirement-match 代码块）` |
| G6 | `conclusion: pass` 且没有 `fail` 项 | `passed` | 无 |
| G6 | `conclusion: pass` 但有 `fail` 项 | `rejected` | `[需求门·G6 打回] <条目差距…>；结论写 pass，但有条目判 fail，按打回处理` |
| G6 | `conclusion: reject` | `rejected` | `[需求门·G6 打回] <条目差距… + gaps 数组（去重）>`；一条差距都没写时补 `打回但未写明差距` |

备注最后按码点截到 500（与 `stratix_mission_checkpoint` 同口径）；`gaps` 最多保留前 20 条。
**解析不了不算通过**：交付里没有块、JSON 坏、必填项缺失，一律 `malformed`。

## 四种未通过状态

| 状态 | 含义 | 怎么才能过 |
|---|---|---|
| `open` | 门已登记，问初还没交裁定 | 交一份可解析的澄清单 / 对照单 |
| `awaiting_answers` | 需求澄清有问题待人回答 | 人回答后问初重新交澄清单（`questions` 为空即 `passed`） |
| `rejected` | 需求对照被打回 | 按差距返修后重新交对照单 |
| `malformed` | 交付无法解析（没写块 / JSON 坏 / 必填项缺） | 按协议重交 |

`passed` 之外的四种状态都算「门没过」。裁定以**最近一次**为准：`passed` 之后再来一条裁定也会改回去，事件一条不少（审计留痕）。

## 账本（`<dataDir>/requirement-gates.jsonl`）

一行一条事件，**只追加**：

| 事件 | 字段 |
|---|---|
| `register` | `at` / `missionId` / `kind` / `parentMissionId` / `instanceId` |
| `verdict` | `at` / `missionId` / `status` / `questions` / `gaps` / `taskId` |

- 登记：同 id 同 kind 同 parent ⇒ 幂等（不追加事件）；不同 ⇒ 冲突，登记被拒。
- 裁定：没登记的 mission 记不了；已登记的按裁决结果追加一条 `verdict`。
- **账本里不存原始交付文本**，只存清洗后的 `questions` / `gaps`。
- 写失败不外抛：内存状态照常更新，原因留在 `lastWriteError()`（下次写成功清空）。
- 读回：文件不存在 = 空账本；坏行（不是 JSON / 形状不合法）跳过；未登记 id 的孤儿 `verdict` 忽略；
  整个文件读不了（目录不可读等）抛 `RequirementGateReadError`，不吞成「没有需求门」。

## 机制保证

- **任务完成 ≠ 门通过**：门的通过只认账本里最近一次裁定是 `passed`，与任务自己的回报无关。
- **门没过关单被 core 拒绝**：`MissionManager.completeMission` 在相位守门之前先问 `options.completionGuard`
  （由组合根注入，core 不读账本）。守门说没过 ⇒ 返回 `null`、任务原样不动、发一条 warn Notice
  （`任务「…」不能关单：<detail>`），并经 `onRejection` 上报结构化事实
  `{ command: 'mission.complete', code: 'requirement-gate-not-passed', targetId }`。
  只有 `running` 的任务才问守门，非法迁移照旧；守门先于父任务聚合验收门；不设守门时行为与此前完全一致。
- **进缺口账本**：上面的结构化事实走 core 既有的 `CommandRejectionPort`。
  现状（mission_1796698998842_32 R1 起逐字入账）：`src/app/services/gap-ledger-core-bridge.ts` 的逐字码清单（`VERBATIM_CODES`）
  已含 `requirement-gate-not-passed`，账本里记的就是这个码本身（R2 时落进兜底、被记成 `illegal_transition`）；
  用例在 `src/app/__tests__/requirement-gate.test.ts` 与 `src/app/__tests__/gap-ledger-core-bridge.test.ts`。

## 落地范围（R1 + R2）

| 件 | 位置 |
|---|---|
| 纯逻辑：解析、裁决、账本折叠 | `src/app/services/requirement-gate.ts` |
| Node 落盘 | `src/app/services/persistence/requirement-gate-node.ts` |
| 关单守门端口 | `src/core/mission/manager.ts`（`MissionManagerOptions.completionGuard`、`MissionCompletionGuard`、拒绝码 `requirement-gate-not-passed`） |
| 测试（R1） | `src/app/__tests__/requirement-gate.test.ts`、`src/app/__tests__/persistence/requirement-gate-node.test.ts`、`src/core/__tests__/mission-completion-guard.test.ts` |
| 任务收尾（R2） | `src/stratix-gateway/service/mission-report.ts`（`settleMissionFromTaskReport`：completed 回报先解析裁定，门没过 ⇒ `gate_held` + 检查点，不关单）|
| service 装配 + boot 透传（R2） | `src/stratix-gateway/service/stratix-service.ts`（`requirementGates` / `missionCompletionGuard` 两个可选端口；`createRequirementGateCompletionGuard`）、`src/stratix-gateway/service/boot.ts` |
| gateway 组合根（R2） | `src/stratix-gateway/index.ts`（`createNodeRequirementGateLedger({ dataDir })` → service 与两个 MCP 宿主共用同一个实例；关单守门端口注入）|
| MCP 端口（R2） | `src/stratix-gateway/mcp/types.ts`、`src/stratix-gateway/mcp/context.ts`（`host.requirementGates`）|
| 拆解登记 + 人工关单拦截（R2） | `src/stratix-gateway/mcp/tools/mission.ts`（`stratix_mission_decompose` 的 `children[i].gate`、`stratix_mission_complete` 的门预检）|
| 副驾摘要（R2） | `src/stratix-gateway/mcp/tools/governance.ts`（`stratix_copilot_status` 的 `requirement_gates` 段）|
| 测试（R2） | `src/stratix-gateway/service/__tests__/mission-report.test.ts`、`src/stratix-gateway/service/__tests__/requirement-gate-wiring.test.ts`、`src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` |
| 放弃出口 + 摘要过滤终态门 + 逐字码（mission_1796698998842_32 R1） | `src/stratix-gateway/mcp/tools/mission.ts`（`stratix_mission_cancel` 的放弃出口）、`src/stratix-gateway/mcp/tools/governance.ts`（`requirement_gates` 段的 `omitted_terminal`）、`src/app/services/gap-ledger-core-bridge.ts`（`VERBATIM_CODES`）；对等账本 `src/architecture/command-parity-ledger.ts` |
| 副驾摘要按实例过滤（mission_1796770596007_7 S2） | `src/stratix-gateway/mcp/tools/governance.ts`（`requirement_gates` 段的 `omitted_other_instance`、`needs_you` 段的需求门一路）|

## 已知边界

- **MCP 面的错误码是过渡口径**：需求门的两种拒绝暂借既有码 —— 没有账本的宿主带 `gate` 拆解 ⇒ `internal_error`；门未过的人工关单 ⇒ `illegal_transition`
  （门 / 状态 / 待答问题 / 差距写在 message / hint 里）。专用码 `requirement_gate_unavailable` / `requirement_gate_not_passed` 与结构化 `details`
  要先改错误码目录与失败信封形状（`src/stratix-gateway/mcp/envelope.ts`，不在 R2 写范围），后续单启用；
  `src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` 里有一条断言现状的用例，目录补上后会变红提醒改码。
- **stdio 宿主没有需求门账本**：`src/stratix-gateway/mcp/bin/stratix-mcp.ts` 不接 `requirementGates`（没有 dataDir）—— 带 `gate` 的拆解在那里会被拒，
  副驾摘要的 `requirement_gates` 段如实报 `not_available`。
- **账本文件整体读不了时 gateway 启动失败**：`createNodeRequirementGateLedger` 在启动时读回全量事件，读不了按 R1 的设计抛
  `RequirementGateReadError`（不吞成「没有需求门」）；组合根没有包 try/catch，这是有意的 fail-closed，坏行仍会被跳过。
- **需求门卡住的 running 任务可以放弃**（mission_1796698998842_32 R1）：`stratix_mission_cancel` 对 `running` 且挂着未通过需求门的编组任务改派 core 既有的 `mission.cancel`（→ `cancelled`，留墓碑），回执 `abandoned: true`。这是给「门拦下之后 MCP 面没有出口」补的口（撤掉只认未开工、关单又被同一道门拦，没人回答时任务永远占着在制名额），**不是放宽撤掉** —— 没挂门 / 门已 `passed` 的 `running` 任务照旧 `illegal_transition`，通用的叫停仍只在界面（`docs/COMMAND-PARITY.md`）。放弃**不动账本**：门仍在账本里，副驾摘要的 `requirement_gates` 段按任务相位把它过滤掉（计入 `omitted_terminal`）。
- **缺口账本的码映射**：`requirement-gate-not-passed` 已按逐字码入账（见上「进缺口账本」）。
- **一句话建队尚未带需求门**：建队时不会自动登记两道门（后续单）。
- **界面尚无需求门展示**：HUD / 世界态里看不到门的状态，只有关单被拒时的 Notice（后续单）。
- 账本只追加、不轮转、不清理；`passed` 的门永久留在文件里。
