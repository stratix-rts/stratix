# mission_1796653799589_22 K2 执行报告 —— 缺口账本：MCP 拒绝口入账 + 副驾摘要 gap_ledger 段 + gateway 装配

**任务**：P0「缺口账本：被拒的 MCP / 界面命令自动计数留样例，进副驾摘要，定期复盘立单」的 **K2**。
K1 已交付账本存储（`src/app/services/gap-ledger.ts` + `src/app/services/persistence/gap-ledger-node.ts`）；本单把它接到两处：**MCP 拒绝口**与**副驾摘要**，并在 gateway 装配。界面命令的拒绝口是 K3，不在本单。

## 执行事实

| 项 | 值 |
|---|---|
| 执行者 | 衡宇（claude-code 通道 worker） |
| 模型标识 | `MiniMax-M3.1-Flash`（运行时上下文给出的模型身份；无独立标识接口可读，故按上下文记录） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796685262306_10/worktree` |
| 分支 | `autopilot/mission-gap-ledger-k2-mcp`（基线 = `origin/master`，HEAD `2d76f1fc`） |
| 基线核对 | `git log --oneline -5` 见 `71ca0076 feat(gap-ledger): mission_1796653799589_22 K1 缺口账本存储…` 与 `1090080a feat(mission_1796653799590_25): C1 项目级上下文文件 context.md + MCP 三件工具` ⇒ 两个基线提交都在，符合派单要求 |
| 运行时 | 每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；实跑 `node -v` = **v23.11.1**、`npm -v` = **10.9.2**（未用 `mise exec --`） |
| 开工时间（UTC） | `2026-12-07T23:15:37Z`（= 首个改动落盘的 mtime；开工瞬间未取 `date -u`，故用**可核验的文件 mtime**回推，不编造） |
| 末次验收起止（UTC） | `2026-12-07T23:18:15Z` → `2026-12-07T23:19:00Z`（四条验收命令按派单顺序跑完） |
| 报告取时（UTC） | `2026-12-07T23:19:00Z` |
| 轮数 | 首轮；质量返修轮数 **0** |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有写范围内 6 个既有文件 + 2 个新文件 + 本报告） |
| 既有断言改动 | **0 条**（新测试文件从参考目录逐字节复制，**一字未改**；既有测试文件未碰） |
| 人工介入次数 | **0** |

---

## 一、改了什么

### A. 端口 `McpHost.gapLedger`

| 文件 | 行 | 改动 |
|---|---|---|
| `src/stratix-gateway/mcp/types.ts` | 27 | `import type { GapLedger, GapRejectionInput } from '../../app/services/gap-ledger';`（在 `ContextFileStore` 那行之后） |
| 同上 | 40–41 | `/** 缺口账本「记一笔」的入参… */` + `export type { GapRejectionInput };`（协议层只认这个形状，不拉数据面依赖） |
| 同上 | 306–316 | `McpHost` 新增 `readonly gapLedger?: GapLedger;`（缺省 = 本进程没有账本 ⇒ 被拒时不记、副驾报 `not_available`） |
| `src/stratix-gateway/mcp/context.ts` | 14 | `import type { GapLedger } from '../../app/services/gap-ledger';` |
| 同上 | 64–65 | `CoreMcpHostOptions` 新增 `readonly gapLedger?: GapLedger;`（只有接了 dataDir 的 gateway 装配） |
| 同上 | 162 | `const gapLedger = options.gapLedger;` |
| 同上 | 185 | `...(gapLedger ? { gapLedger } : {}),`（缺省不挂这个键） |

### B. MCP 拒绝口 `src/stratix-gateway/mcp/server.ts`

| 行 | 改动 |
|---|---|
| 27–34 | 顶部 `import type { … } from './types';` 增 `GapRejectionInput` 与 `ToolCallResult` |
| 115–121 | `asArgsRecord(value)`：对象就用它，其它形状当「没给」 |
| 122–126 | `failureCodeOf(result)`：工具自己返回的失败信封里的错误码（取不到 → `unknown`） |
| 127–139 | `recordGap(host, rejection)`：**只记元数据**（脱敏在账本侧）；外层 try/catch 兜底 —— 记账永远不能改变被拒调用的回执；端口缺省（stdio 等宿主）= 不记 |
| 324 | 缺工具名 ⇒ `recordGap(..., { surface:'mcp', tool:'<missing>', code:'missing_tool_name' })` |
| 333–338 | 未知工具 ⇒ `recordGap(..., { surface:'mcp', tool: params.name, code:'unknown_tool', args: asArgsRecord(params.arguments) })` |
| 355–357 | 工具**自己返回**的失败信封（`result.isError === true`）⇒ 入账，错误码取信封里的 `error.code` |
| 361 | 工具抛 `McpToolError` ⇒ 入账，错误码 = `error.code`（schema 门拒收的 `invalid_arguments` 也走这条） |

未捕获异常的 `-32603` 分支**未动**（崩溃不是被拒，不入账）；协议层帧错误（解析/方法/参数级）同样不入账 —— 只有 `tools/call` 里的四条拒绝口入账。

### C. 副驾摘要 `src/stratix-gateway/mcp/tools/governance.ts`

| 行 | 改动 |
|---|---|
| 1 | `import { GAP_LEDGER_DEFAULT_LIMIT, type GapLedgerAggregate } from '../../../app/services/gap-ledger';` |
| 131–134 | `GapLedgerSection` 三态类型：`not_available` / `unavailable` / `available` |
| 136–155 | `gapLedgerSection(host, instanceId, now)`：**读失败不吞**（catch → `unavailable` + reason），否则 `available` + 聚合结果（含 `last_write_error`） |
| 163 | description 增一行：说清 `gap_ledger` 段给什么、读不到时如实报 `unavailable`，**不表示没有缺口** |
| 227 | data 里 `risk_capabilities` 之后增 `gap_ledger: gapLedgerSection(host, instanceId, Date.now()),` |

### D. gateway 装配 `src/stratix-gateway/index.ts`

| 行 | 改动 |
|---|---|
| 37 | `import { createNodeGapLedger } from '../app/services/persistence/gap-ledger-node';` |
| 367–370 | `const gapLedger = createNodeGapLedger({ dataDir });`（`<dataDir>/gap-ledger.jsonl`，只追加）—— **MCP 拒绝口经 `host.gapLedger` 记、副驾摘要经同一个实例读**（同进程同一实例，不分叉） |
| 376 / 385 | 两处 `createCoreMcpHost({ … })` 各加 `gapLedger,`（`mcpHost` 与 `copilotMcpHost` 共享同一账本） |

### E. 新文件（逐字节复制，未改一字）

- `src/stratix-gateway/mcp/__tests__/gap-ledger-wiring.test.ts` ← `dispatch-specs/mission-gap-ledger-k2-src/gap-ledger-wiring.test.ts`（`cmp` 校验：byte-identical）
- `docs/GAP-LEDGER.md` ← `dispatch-specs/mission-gap-ledger-k2-src/GAP-LEDGER.md`（`cp` 逐字节复制）

### F. 文档

- `docs/MCP-SPEC.md:1699`：§5.5 版本演进记录在 `| v1.17 |` 之上新增 `| v1.18 | 2026-12-08 |` 一行（整行照抄派单原文）。

---

## 二、验收（真实输出摘要）

### ① `npx jest src/stratix-gateway/mcp src/app/__tests__/gap-ledger.test.ts src/architecture --runInBand`

```
Test Suites: 26 passed, 26 total
Tests:       371 passed, 371 total
Time:        6.943 s
```
新测试文件单独跑一遍：**10 passed / 10 total**（7 条拒绝口 + 3 条副驾摘要三态）。

### ② `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三条全部无输出报错、退出码 0（只打印 task-engine 的 dist 清单行，属该脚本固有输出）。

### ③ `npx eslint --max-warnings 0 <五个源码文件>`

```
eslint exit=0
```
（只列源码文件 —— 本仓 ESLint ignore 了全部测试文件，列进去必红。）

### ④ `git diff --check`

```
diff-check exit=0
```

**四条全绿，无一条被绕过、无用例被删、无断言被放宽。**

---

## 三、偏差与自裁

1. **锚点落位的一处微调（无行为差异）**：派单把「插入三段模块级函数」的位置写成"`export function jsonRpcError(` 这一行之前"。若照字面插在该行之前，会把 `jsonRpcError` 自己的 JSDoc（`/** JSON-RPC error 帧… */`）截成两半、让它挂到新函数头上。故实际插在该 JSDoc **之前**（即 `jsonRpcError` 声明之前），函数相对次序与派单意图一致。
2. **同类微调两处**：`types.ts` 的 `export type { GapRejectionInput };` 插在 `JsonRpcId` 的 JSDoc **之前**（保住 `JsonRpcId` 的注释归属）；`server.ts` 四处 `recordGap` 的缩进按文件实际层级（10/12 空格）写，与派单片段里的 14 空格示例不同 —— ESLint 缩进规则以仓库实际为准。
3. **`GapLedgerSection` 的 available 变体**按派单原文写 `{ readonly status: 'available' } & GapLedgerAggregate;`。实现里 `summary()` 返回的是完整 `GapLedgerSummary`（含 `last_write_error`），展开后多带这一个字段；TS 的多余属性检查不作用于展开式，故 typecheck 通过、副驾摘要仍如实带出写失败事实（与新测试的 `last_write_error` 断言一致）。**未擅自改窄类型**。
4. **未越界**：账本存储 `src/app/services/gap-ledger*.ts` 与其测试、core 一律未动；未新增依赖、未碰 lockfile、未 push / PR / merge / rebase / amend；未写主检出与 `.long-run-agent`。
5. **界面命令拒绝口（HUD 面）未做** —— 按派单属 K3，本单只做 MCP 面。
6. **账本文件落盘位置**：`<dataDir>/gap-ledger.jsonl`（service 进程独占写），与 K1 `GAP_LEDGER_FILE_NAME` 一致；未新增持久化表、未新增状态机、未新增错误码。
