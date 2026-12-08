# 需求门 R2 执行报告（mission_1796617749310_16 R2：账本接进任务收尾与 MCP + gateway 装配）

> 角色：验潮（openclaw 通道 worker）　轮次：R2 首轮，返修 0 轮　一次通过率：待父会话复核

## 0. 需要父会话裁决的偏差（置顶）

**① 两枚新错误码与结构化 `details` 没有按合同字面落（写范围卡点）。**
合同 F.1 / F.2 点名 `McpToolError('requirement_gate_unavailable', …)`、`McpToolError('requirement_gate_not_passed', …)` 并要求 `details` 带
`gate / status / questions / gaps`。落不了的原因（读码，未实跑对照实验）：

- `src/stratix-gateway/mcp/envelope.ts:42` —— `MCP_ERROR_CATALOG: Readonly<Record<McpErrorCode, …>>` 是附录 A 的**唯一实现处**。把两枚码加进
   `McpErrorCode`（`mcp/types.ts:162`，在写范围内）而不补目录，`npm run typecheck` 在 envelope.ts 变红；运行期
  `envelope.ts:178` `overrides?.retryable ?? base.retryable` 在 `base` 为 `undefined` 时抛 TypeError，被 server 层转成 `-32603`（不是业务失败信封）。
- 失败信封是四元组 `code / message / retryable / hint`（`envelope.ts:15`），没有 `details` 字段。
- `envelope.ts` 不在本单写范围；既有报告都把「越界改动文件数 = 0」当硬指标，所以**没动它**。

做法：暂借语义最近的既有码 —— 没有账本的宿主带 `gate` ⇒ `internal_error`（与 `contextFile` / `sendChatRound` / `readSessions` 端口未接同一口径，`tools/context-file.ts:30`）；
门未过的人工关单 ⇒ `illegal_transition`（与本工具对 core 聚合验收门拒绝的报法同一口径）。门 / 状态写进 `message`，待答问题 / 差距与下一步写进 `hint`
（`mcp/tools/mission.ts:1428` `requirementGateHoldHint`，四种未通过状态各一句）。

后续最小改法（三处，都是增量）：`mcp/types.ts` 的 `McpErrorCode` 加两枚码 → `envelope.ts` 的 `MCP_ERROR_CATALOG` 补两条 →
`mcp/tools/mission.ts:1362` 附近与 `③½ 需求门可用性`（`mission.ts:605`）两处的码字面量换回专用码并补进两个工具的 `errors`。
`mcp/__tests__/requirement-gate-tools.test.ts` 最后一条是**现状钉子**（断言目录里还没有这两枚码），目录补上后它会变红提醒改码。

**② 守门的判定逻辑没有写成 `index.ts` 里的字面量闭包。** 合同 D.2 给的是内联箭头函数；按「分支逻辑放进能脱离进程测试的函数，组合根只拼端口」，
把它落成 `service/stratix-service.ts:259` 的 `createRequirementGateCompletionGuard(gates)`（逐字同一份判定），`index.ts:306` 只做
`missionCompletionGuard: createRequirementGateCompletionGuard(requirementGates)`。理由：组合根那层只有真机才跑得到，内联写法四条分支零覆盖。

## 1. 执行事实

| 项 | 值 |
|---|---|
| 执行者 / 模型 | 验潮（openclaw）／`newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796693611136_4/worktree` |
| 分支 / 基线 | `autopilot/mission-wenchu-r2-wiring`；开工 HEAD `39073414`（R1 提交，message 含 `mission_1796617749310_16` 与 `R1`） |
| master 漂移 | 无：`origin/master = 6d081188`，`git log HEAD..origin/master` 为空 |
| 运行时 | `node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`） |
| 开工时间（UTC） | `2026-12-08T01:33:39Z`（`date -u`） |
| 最后一条验收命令跑完（UTC） | `2026-12-08T01:57:19Z`（`date -u`） |
| 越界（写范围外）改动文件数 | **0**（`git diff --name-only` 11 个文件全在写范围内，另加 2 个新测试 + 本报告） |
| 既有断言改动 | **0 条** |
| push / PR / merge / rebase / amend | 都没做 |

## 2. 落了哪些文件

| 文件 | 落点 |
|---|---|
| `service/mission-report.ts` | `output?`（:48）、`requirementGates?`（:101）、`gate_held`（:78）、门判定插在「收尾裁决交给 core」之前（:155–168）、文件头 `@since` |
| `service/stratix-service.ts` | 两个可选端口（:209 / :215）、`completionGuard` 条件展开（:352）、缺省 `onMissionSettled` 带账本与 `output`（:506 / :513）、`createRequirementGateCompletionGuard`（:259） |
| `service/boot.ts` | 选项声明（:217 / :219）与透传（:444 / :445） |
| `index.ts` | `createNodeRequirementGateLedger({ dataDir })`（:287）、`bootStratixService` 两项（:301 / :306）、两个 `createCoreMcpHost`（:396 / :406） |
| `mcp/types.ts` / `mcp/context.ts` | `McpHost.requirementGates?`（types :327）；`CoreMcpHostOptions` + host 组装（context :68 / :166 / :190） |
| `mcp/tools/mission.ts` | schema `gate`（:527）、`readGate`（:1701）、派发前可用性检查（:605）、落地后登记（:683）、回执 `gates`、关单拦截（:1362）、`requirementGateHoldHint`（:1428） |
| `mcp/tools/governance.ts` | `requirementGatesSection`（:181）、返回体 `requirement_gates`（:277，紧跟 `gap_ledger`） |
| 测试 | `mission-report.test.ts` 追加 9 条（3 → 12）；新建 `requirement-gate-wiring.test.ts` 6 条；新建 `requirement-gate-tools.test.ts` 15 条 |
| 文档 | `docs/MCP-SPEC.md`（头部 Spec v1.17 → v1.20、变更日志 v1.20、§2.21 / §2.22 正文、附录 A 两行）；`docs/REQUIREMENT-GATE.md`（状态、落地范围 R1 + R2、已知边界） |

## 3. 验收命令（最后一次代码改动之后，按派单顺序）

| # | 命令 | 退出码 | 摘要 |
|---|---|---|---|
| 1 | `npx jest src/stratix-gateway/service src/stratix-gateway/mcp src/app/__tests__/requirement-gate.test.ts src/core/__tests__/mission-completion-guard.test.ts src/architecture --runInBand` | 0 | `Test Suites: 52 passed, 52 total`；`Tests: 614 passed, 614 total`（动手前基线 50 / 584，增量 2 套件 / 30 条 = 新增用例数 9 + 6 + 15） |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三步全过，无 `error TS` |
| 3 | `npx eslint --max-warnings 0`（派单点名的 8 个源码文件） | 0 | 无输出 |
| 4 | `git diff --check` | 0 | 无输出 |

## 4. 新用例的变异抽检

脚本：精确字符串替换、恰好命中一处才算改上；每条跑对应用例后还原并逐字节比对（16 条全部 `restored=true`，工作区无残留）。

- **杀死 15 条**：门没过不拦（6 红）、不写检查点（3 红）、failed 终态也解析（1 红）、不记裁定（5 红）、没账本也放行带 gate 的拆解、`gate` 混进 spec、
  登记冲突吞掉、收尾回调不传输出全文 / 不传账本（各 2 红）、守门不认 `passed`、守门端口不注入、boot 两项不透传（各 1 红）、摘要段不查标题、有账本也报 `not_available`。
- **1 条只在编译期被挡**：`stratix_mission_complete` 的门判定条件（`mission.ts:1362`）。`if (gate)` 与 `if (gate && false)` 两种改法都让套件编译失败
  （`gate` 可能为 `null`；`passed` 进不了 `requirementGateHoldHint` 的入参类型）—— 没拿到运行期的红，如实记为「类型系统拦截」，不算杀死也不算存活。
- 首轮另有 2 条因编译失败不计（`false && …` 写法），换成类型合法的改法后已杀死（上面「不写检查点」「有账本也报 not_available」）。

## 5. 施工中红过的（都已修，原因如下）

- 新测试文件 2 次编译错：替身账本漏了 `recordVerdict`；`as const` 用在函数调用结果上。
- 新测试 7 条红：计数宿主把「建父任务」的命令也数了进去（改成经另一条不计数的宿主建父任务）；`rejected` 的 hint 正则漏了证据段。均为夹具问题，实现未改。
- 源码 ESLint 2 次红：未用导入 `RequirementGateState`；`index.ts` 的 `import/order`。都已修。

## 6. 未验证项与观察（不在本单写范围或没来得及做）

1. **「有无目录条目」两组对照实验没做**（时间）：第 0 节①的结论来自读码（`envelope.ts:42` / `:178`），不是实跑。
2. **`index.ts` 的三处装配没有单测直接加载**（需要真 gateway 启动）；守门判定本身有单测，`bootStratixService` 透传有真跑 boot 的用例（临时目录真 SQLite + echo 型 fake transport）。
3. **`gap-ledger-core-bridge.ts` 的逐字码清单仍没有 `requirement-gate-not-passed`**（REQUIREMENT-GATE.md 里 R1 留的 ⚠️；文件不在写范围）：core 守门拒绝进缺口账本时仍会被记成 `illegal_transition`。
4. **stdio 宿主（`mcp/bin/stratix-mcp.ts`，写范围外）没接账本**：那里带 `gate` 的拆解会被拒、摘要段报 `not_available`（与缺口账本同款行为）。
5. **登记不是拆解的一部分**：拆解由 core 原子落库、登记在后；登记冲突 ⇒ `internal_error`，树已落地、不回滚（按合同）。
6. **`requirement_gates` 段不按实例过滤**（合同只说 `listOpen()` 全量）：与摘要其余各段的「按 instance_id 隔离」不一致，要不要过滤留给产品定。
7. **账本文件整体读不了时 gateway 启动失败**：R1 设计的 fail-closed，组合根照合同没包 try/catch；坏行仍会被跳过。
8. **`docs/MCP-SPEC.md` 头部版本号**：v1.18 / v1.19 没同步头部（停在 v1.17），本单直接改成 v1.20。
9. 全量 Jest 没跑（按合同由父会话负责）；`requirement-gate-tools.test.ts` 里 for 循环生成的 4 条用例缩进没格式化（测试文件不在 ESLint 范围）。

验收通过（四条命令全绿；第 0 节两项偏差待裁决）。
