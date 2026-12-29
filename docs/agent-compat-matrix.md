# Stratix 传输矩阵与内置 Adapter 能力公布（Agent 兼容 P0.5）

> 本单：task_1797555037295_33 · AGENT-COMPAT §8 P0 第 5 项「公布 Stratix MCP 实际版本与传输矩阵」。
> 纯文档 + 校对脚本；**代码权威在源码**，本文是源码能力声明的公布面，由脚本钉住不漂移。

## 1. 版本公布

| 项 | 值 | 代码位置 |
|----|----|----------|
| Stratix MCP server 名 | `stratix` | `src/stratix-gateway/mcp/server.ts`（`MCP_SERVER_NAME`） |
| Stratix MCP server 版本 | `0.1.5` | `src/stratix-gateway/mcp/server.ts`（`MCP_SERVER_VERSION`；与 `package.json` 的 `version` **同值** —— server 就装在这个包里，发版时同 PR 同改；task_1798433676158_24 把停在 0.1.3 的存量漂移纠偏到包版本真值） |
| MCP 协议版本（protocolVersion） | `2024-11-05` | `src/stratix-gateway/mcp/server.ts`（`MCP_PROTOCOL_VERSION`；`initialize` 回执的 `protocolVersion` 逐字同值） |
| MCP 协议版本暴露面 | `initialize` 回执的 `protocolVersion` 字段（**唯一**一处）；world_snapshot 的 `server` 段（`build` / `started_at` / `tool_count` 三键）与 `GET /api/health`（`version` / `commit`）**都不带**协议版本 | `src/stratix-gateway/mcp/server.ts`（`initialize` 分支） |
| 构建指纹 buildId | `STRATIX_BUILD_ID` 环境变量优先，否则组合根捕获的 git commit；都拿不到 ⇒ null（工具层投影兜 `unknown`，不编造） | `src/stratix-gateway/mcp/server-version.ts`（`resolveBuildId`） |
| 包版本 | `0.1.5` | `package.json`（`version`） |

**传输矩阵三视图（tools/list 按调用方身份分面 · 件数）**：

| 面 | 入口 | 工具件数 | 白名单事实源 |
|----|------|----------|--------------|
| 主面 | HTTP `/mcp` | 103 件 | `DEFAULT_MCP_TOOLS`（`src/stratix-gateway/mcp/server.ts`；= 83 件逐动作工具 + S2a 四域工具 + S2b 七域工具。件数口径 = 注册表；`/mcp` 端点在组合根另挂 `PIPELINE_MCP_TOOLS` 3 件 + `EXECUTOR_ONBOARD_MCP_TOOLS` 2 件，该端点 tools/list 实际 99 件） |
| 副驾面 | HTTP `/mcp/copilot` | 81 件 | `ATLAS_COPILOT_MCP_TOOL_NAMES`（`src/stratix-gateway/mcp/copilot.ts`；含 `...MEMO_MCP_TOOL_NAMES` 展开的备忘录 4 件、S2a 四域工具与 S2b 七域工具） |
| 主面 | HTTP `/mcp` | 103 件 | `DEFAULT_MCP_TOOLS`（`src/stratix-gateway/mcp/server.ts`；= 83 件逐动作工具 + 11 件域工具。件数口径 = 注册表；`/mcp` 端点在组合根另挂 `PIPELINE_MCP_TOOLS` 3 件 + `EXECUTOR_ONBOARD_MCP_TOOLS` 2 件，该端点 tools/list 实际 99 件） |
| 副驾面 | HTTP `/mcp/copilot` | 81 件 | `ATLAS_COPILOT_MCP_TOOL_NAMES`（`src/stratix-gateway/mcp/copilot.ts`；含 `...MEMO_MCP_TOOL_NAMES` 展开的备忘录 4 件与 11 件域工具） |
| worker 面 | stdio | 10 件 | `WORKER_MCP_TOOL_NAMES`（`src/stratix-gateway/mcp/worker.ts`） |

三行件数由 `npm run check:compat-matrix` 钉住（脚本静态解析上表「白名单事实源」列指向的源码，取**展开后**的
有效件数 —— 副驾面的 74 = 70 件字面量 + `...MEMO_MCP_TOOL_NAMES` 展开的 4 件，少一行展开即红）。

**传输矩阵来源**：本表由 `src/app/services/cli-transport/adapters/` 各家 `*_ADAPTER_CAPABILITY`
声明与 `capability-registry.ts` 反推事实生成，登记基点 commit
`8c1acb5575a4de45c0f902aedd260a944b0fd20d`（2026-12-18）。
**生成/校对命令**：`node scripts/design/compat-matrix-check.mjs`（等价入口：`npm run check:compat-matrix`）
（从 adapter 源码抽取能力声明与本表逐字段对照 + 校验全部证据路径真实存在 + 核对 MCP-SPEC 公布的
工具件数 / worker 白名单件数 / MCP 协议版本与代码一致 + 核对本文 §1 的包版本、`MCP_SERVER_VERSION`
与包版本的一致性、以及上表三视图的展开后件数 + 核对协议版本暴露面口径；不一致非零退出）。
该命令已挂在 CI 上（`.github/workflows/ci.yml` 的 `contract` 作业）—— 公布面漂移不必等人想起来才被发现。

## 2. 口径说明：「内置七家 + aider / custom 附录」

本文的公布面 = **内置七家** Adapter ＋ **附录**（aider 与 `custom:<id>`）。

- **内置七家**：`claude-code` / `codex` / `opencode` / `kimi` / `openclaw` / `dsh` / `minimax`
  —— 与 `src/app/services/cli-transport/adapters/index.ts` 的 `CLI_ADAPTER_FACTORIES`、
  `core/types.ts` 的 `AGENT_KINDS` 同词表（`BuiltinAgentKind`）。
- **附录**：`aider`（T3 显式接线工厂，不在 `BuiltinAgentKind` 词表）与 `custom:<id>`（动态注册段）—— 见 §6。

`docs/AGENT-COMPAT.md` §8 P0 验收行原文写的是「六家内置 Adapter」，那与仓库实际词表不符：
已归位为「**内置七家**」，并注明 aider / custom 走附录口径（task_1797897779014_23 · S2）。
仓内凡说「每家」的地方，含义一律是「内置七家」；非七家的一律走附录，且**必须具名登记**
（`src/app/services/cli-transport/adapters/capability-registry.ts` 的 `ADAPTER_CAPABILITY_EXCLUSIONS`）
—— 不许沉默缺席：契约测试按「adapters 目录下每个导出 `*_ADAPTER_CAPABILITY` 的文件」穷举扫描，
谁有能力声明谁就必须被登记（七家注册表 ∪ 具名排除名单），漏登记即红。

## 3. 内置 Adapter 能力表（七家）

字段词表与语义见 `src/app/services/cli-transport/adapters/capability.ts` 文件头
（等级互斥、逐级；`cli-supported-not-wired` = CLI 有旗标但 adapter 未接线，不冒充支持）。
本表逐字段等于各家 `*_ADAPTER_CAPABILITY` 声明，由 `scripts/design/compat-matrix-check.mjs` 钉住。

| kind | binary | streaming | schema | resume | resumeFlag | cancel | steer | CLI 版本 | 能力证据（仓内相对路径） |
|------|--------|-----------|--------|--------|------------|--------|-------|----------|--------------------------|
| `claude-code` | `claude` | `line-events` | `wired` | `session-id-flag` | `--resume` | `local-kill` | `none` | 2.1.348 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/claude-code-2.1.348-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/claude-code-2.1.348-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/claude-stream-json-2.1.337-glm-5.3-flash.jsonl`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-reviewer-turn.jsonl`、`src/app/__tests__/cli-transport-adapters.test.ts` |
| `codex` | `codex` | `line-events` | `wired` | `session-id-flag` | `resume` | `local-kill` | `none` | 0.178.0 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/codex-0.178.0-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/codex-0.178.0-exec-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-argv.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-turn.jsonl`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-output-schema-missing-file-stderr.txt`、`src/app/__tests__/cli-transport-adapters.test.ts` |
| `opencode` | `opencode` | `line-events` | `unsupported` | `session-id-flag` | `--session` | `local-kill` | `none` | 2.6.4 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-exec-turn.jsonl`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-run-free-model-exec-turn.jsonl`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/opencode-2.6.4-auth-list.txt`、`src/app/services/cli-transport/adapters/__tests__/opencode-e2e-fixtures.test.ts`、`src/app/services/cli-transport/__tests__/opencode-attach-drift.test.ts`、`src/app/__tests__/cli-transport-adapters.test.ts` |
| `kimi` | `kimi` | `line-events` | `unsupported` | `session-id-flag` | `--session` | `local-kill` | `none` | 2.10.1 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/kimi-2.10.1-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/kimi-2.10.1-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/kimi-stream-json-2.9.0.jsonl`、`src/app/__tests__/cli-transport-adapters.test.ts` |
| `openclaw` | `openclaw` | `whole-document` | `unsupported` | `session-id-flag` | `--session-id` | `local-kill-plus-remote-stop` | `none` | 2026.12.1 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/openclaw-2026.12.1-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/openclaw-2026.12.1-agent-help.txt`、`src/app/__tests__/cli-transport-adapters.test.ts`、`src/app/__tests__/cli-transport-openclaw-stop.test.ts` |
| `dsh` | `npx` | `line-events` | `unsupported` | `session-id-flag` | `--session-id` | `local-kill` | `none` | 0.3.0-rc.2 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/dsh-0.3.0-rc.2-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/dsh-0.3.0-rc.2-headless-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797964724440_7/dsh-0.3.0-rc.4-headless-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-219/dsh-0.2.2-rc.5-openai-gateway.jsonl`、`src/app/services/cli-transport/adapters/__fixtures__/task-219/dsh-0.2.2-rc.5-openai-gateway-requests.json`、`src/app/__tests__/cli-transport-dsh.test.ts` |
| `minimax` | `mise` | `line-events` | `cli-supported-not-wired` | `session-id-flag` | `--session` | `local-kill` | `none` | 0.8.3 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/mcode-0.8.3-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/mcode-0.8.3-exec-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/mcode-exec-nocredentials-0.8.3.txt`、`reports/agent-compat/task-217-01/probe.json`、`src/app/__tests__/cli-transport-adapters.test.ts` |

opencode 的两代样例并存（旧的**不删**，那是历史证据）：2.5.1 时代的样例仍在
`src/app/services/cli-transport/adapters/__fixtures__/task-1797400632662_18/`，2.6.4 时代的样例在
`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/`；本表与
`OPENCODE_ADAPTER_CAPABILITY` 声明**只认 2.6.4 这一份**（`src/app/services/cli-transport/adapters/opencode.ts`）。

列语义速记：

- **streaming**：`line-events` = 逐行 JSONL/NDJSON 机器事件；`whole-document` = 整篇 JSON 文档（openclaw `--json` pretty-print，不是逐行）。
- **schema**：`wired` = CLI 有 JSON Schema 旗标**且 adapter 已接线**（claude `--json-schema`、codex `--output-schema <FILE>`；装配有单测，真实运行样例仍缺，不冒充 verified）；`cli-supported-not-wired` = CLI 有旗标但 adapter 不接线（minimax mcode `--output-schema`，help 实读）；`unsupported` = help 实读无此旗标。
- **resume / resumeFlag**：sessionId 原样透传给哪个旗标（codex 是位置参数 `exec resume <id>`，故 resumeFlag 为 `resume`）。
- **cancel**：`local-kill` = 本地杀进程树即可（CLI 进程即执行体）；`local-kill-plus-remote-stop` = 本地杀树之外还要发一条命令收掉远端执行体（openclaw 网关形态 `chat.abort`；exec 形态一轮一会话、无远端 run）。
- **steer**：当前七家皆无（CliAdapter 契约里没有 steer 钩子；声明成 supported 必须有钩子为证）。
- **CLI 版本**：本机实测的 CLI 版本（与证据列 version/help fixture 一致），不是 adapter 版本。

## 4. 传输层公共维度（七家共用，与 adapter 无关）

以下维度在 transport/runtime 层实现，**对所有 adapter 同口径生效**；
逐项给代码位置与测试证据（对应 AGENT-COMPAT §7.3 / §7.4 / §7.6 与 §8 P0 第 4 条）。

| 维度 | 代码位置（文件 + 符号） | 测试 / fixture 证据 |
|------|--------------------------|---------------------|
| stream-json / 机器事件解析 | 各家 adapter 的 `parse*` 行翻译（`src/app/services/cli-transport/adapters/` 各家文件）；切行由 `src/app/services/cli-transport/runtime.ts` 按 `outputMode` 决定 | 主表证据列的固定版本 fixture + `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` |
| response schema | `src/app/services/cli-transport/transport.ts`（`CliAdapter.responseSchemaSupport`；opt-in：`SpawnOptions.responseSchema` / `responseSchemaPath` 才装配旗标，能力错配快速失败 `capability_unsupported`）；接线事实反推见 `src/app/services/cli-transport/adapters/capability-registry.ts`（`deriveAdapterCapabilityFacts`） | `src/app/__tests__/cli-transport-response-schema-p0.test.ts` |
| runId + seq | `src/app/services/cli-transport/transport.ts`（`SpawnOptions.runId` opt-in ⇒ 出流事件统一盖 `runId`+`seq`，seq 本轮严格从 1 递增；`TransportRunContext`） | `src/app/__tests__/cli-transport-run-context-p0.test.ts` |
| accepted receipt | `src/app/services/cli-transport/transport.ts`（`TransportRunReceipt` / `TransportAcceptedEvent`：`status` 恒 `'accepted'`，**受理 ≠ 完成**；prepare/拉起失败 ⇒ 无 accepted 直接 error） | `src/app/__tests__/cli-transport-run-context-p0.test.ts` |
| 取消无孤儿 | `src/app/services/cli-transport/runtime.ts`（`terminate` ⇒ `killTree`，AbortSignal 同路）；远端执行体：`src/app/services/cli-transport/transport.ts`（`CliAdapter.buildStopArgs` / `parseStopOutput` 成对生效，openclaw 实现见 `src/app/services/cli-transport/adapters/openclaw.ts`） | `src/app/__tests__/task-stop-real-process.test.ts`、`src/app/__tests__/cli-transport-openclaw-stop.test.ts` |
| 空闲超时 | `src/app/services/cli-transport/transport.ts`（`SpawnOptions.idleTimeoutMs`；`TransportErrorCode` 含 `idle_timeout`）；判定与豁免（冷启动宽限 / 工作区 git 活动 / 输出事件喂狗）在 `src/app/services/cli-transport/runtime.ts` | `src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts`、`src/app/services/cli-transport/__tests__/wall-clock-three-channel-guard.test.ts` |
| 输出预算 | `src/app/services/cli-transport/transport.ts`（`SpawnOptions.maxOutputEvents`；`TransportErrorCode` 含 `output_budget_exceeded`）；计数与终止在 `src/app/services/cli-transport/runtime.ts` | `src/app/__tests__/cli-transport.test.ts` |
| 杀树 | `src/app/services/cli-transport/transport.ts`（`ManagedProcess.killTree` 合同：只 kill 直接子进程会留孤儿，必须杀整棵树；bwrap/PID namespace 形态见 `src/app/services/cli-transport/pid-namespace-command.ts`）；`src/app/services/cli-transport/runtime.ts`（TERM ⇒ 有限 grace ⇒ KILL 升级 + 收割） | `src/app/services/cli-transport/__tests__/runtime-exit-settle.test.ts`、`src/app/__tests__/task-process-cleanup.test.ts` |
| MCP 通知（`notifications/initialized` / `notifications/cancelled`） | `src/stratix-gateway/mcp/server.ts`（两个通知**都按 no-op 处理**：回 `null`、不回包、不改任何状态；未知方法的提示里点名这两个通知） | `src/stratix-gateway/mcp/server.ts`（方法提示里列出本端点支持的方法与两个通知类方法） |
| MCP 取消（`notifications/cancelled` 的真实语义） | `src/stratix-gateway/mcp/server.ts`（收到 `notifications/cancelled` **不取消在途工具调用**、不回包；中止在途执行体的口径是 transport 层 `terminate` / `killTree`，见上「取消无孤儿」「杀树」两行 —— 两者不是同一条链路） | `src/app/__tests__/cli-transport-run-context-p0.test.ts`（传输层相位与终止口径） |

## 5. 与 AGENT-COMPAT §8 P0 验收行逐条对齐

验收行原文（`docs/AGENT-COMPAT.md` §8 P0，已按 task_1797897779014_23 归位）：
「**内置七家** Adapter 的能力表与代码一致（aider 与 `custom:<id>` 不在七家词表内，其口径见上方「具名排除」，不许沉默缺席）；每家至少一个真实版本样例；取消无孤儿进程；
重复 idempotency key 不重复派单；accepted 不被 UI 显示为完成。」

| 验收行 | 落点与证据 |
|--------|------------|
| 内置 Adapter 的能力表与代码一致 | 本文 §3 主表 = 各家 `*_ADAPTER_CAPABILITY` 声明（`scripts/design/compat-matrix-check.mjs` 钉住；声明 ↔ 代码反推另有 `src/app/services/cli-transport/adapters/capability-registry.ts` 的 `verifyAdapterCapabilityConsistency`；**声明 ↔ manifest 逐能力维度双向一致**另有 `src/app/__tests__/cli-transport-compat-contract-p0.test.ts`：① streaming ↔ machineEvents ② schema ↔ finalStructuredOutput ③ resume ↔ session ④ binary ↔ installSource）。注：验收行已归位为「内置七家」（见 §2）；aider 与 `custom:<id>` 在附录（§6），并已进具名排除名单 |
| 每家至少一个真实版本样例 | §3 证据列每行都含该家 `--version` / `--help` 实测 fixture（`__fixtures__/task-1797400632662_18/`，2026-12-16 采集原样入仓）；minimax/dsh/kimi/claude 另有真机归档（`task-217-01` / `task-219`） |
| 取消无孤儿进程 | §4「取消无孤儿」「杀树」两行：`killTree` 全树终止 + openclaw 远端 `chat.abort`；测试 `task-stop-real-process.test.ts` / `cli-transport-openclaw-stop.test.ts` / `runtime-exit-settle.test.ts` |
| 重复 idempotency key 不重复派单 | **派单级**幂等（发布口径以此为准）：`src/core/task/manager.ts`（幂等**先于**其它守门 —— 命中 `findTaskByIdempotencyKey` 即返回既有 task、**不发 `task.queued`** ⇒ 执行环不重复启动）+ `src/stratix-gateway/mcp/tools/task.ts`（MCP 工具层：入参校验 → 内存查 → SQLite 回查 → 在途挂载占位（防并发误判）→ 命中回放既有回执）；底层查重 `packages/task-engine/src/task-guard.ts`（`findTaskByIdempotencyKey`）；测试 `src/core/task/__tests__/manager-claim.test.ts`、`src/stratix-gateway/mcp/__tests__/task.test.ts`。（另：存储**写**层的 `idempotencyKey` 去重在 `src/stratix-gateway/service/storage-write-routes.ts`、校验在 `src/stratix-gateway/service/storage.ts`、测试 `src/stratix-gateway/service/__tests__/storage-write-routes.test.ts` —— 那是快照写入去重，**不是**派单级幂等） |
| accepted 不被 UI 显示为完成 | 传输层语义已钉死：`TransportRunReceipt.status` 恒 `'accepted'`（受理 ≠ 完成），accepted 与 done 在同一条成功流并存 —— `src/app/__tests__/cli-transport-run-context-p0.test.ts` 第②例。**任务面**已能表达两态（@since task_1797896411455_20 · S4）：派单侧生成 runId 并注入 `SpawnOptions.runId`，任务面把 `accepted` / `done` / `error` 记进 **run 回执**（`src/app/services/task-service.ts` 的 `runReceipt` / `runReceiptByIdempotencyKey`；落库表 `task_run_receipts`，DAO 读口 `loadRunReceiptByIdempotencyKey`），测试见 `src/app/__tests__/cli-transport-run-context-p0.test.ts` 第⑧⑨⑩例。**如实说明**：全仓检索（`src/app/` 非测试代码）未发现把传输层 `TransportAcceptedEvent` 渲染成展示的代码（任务面只把它记成回执事实，不做展示）；HUD 展示面**不在本仓**（已由 commit `2af89f9f` 从主仓物理移出，现由兄弟仓 `stratix-world` 以 dev fallback 形式物化，物化脚本 `scripts/sync-dev-fallback.mjs`），其 demo 回放有独立的「accepted/接单」阶段词表（兄弟仓 `stratix-world/src/hud/components/demo-mode/demo-task-replay.ts`，与 terminal 阶段分离，接单阶段不冒充完成阶段）；API 层 `status: 'accepted'`（`src/stratix-gateway/api/routes/command.ts`）是 HTTP 受理应答、不消费传输事件；后续 UI 接事件流时必须遵守 accepted ≠ done 同一口径 |

**UI 侧口径由兄弟仓 `stratix-world` 承接**（本仓只负责把「已受理 / 已完成」两态如实上送，不定义 UI 语义）。

## 6. 附录：aider 与 custom（不在内置词表内）

### aider（T3 显式接线工厂，generic text/edit）

`aider` 不在 `BuiltinAgentKind` 词表内（`src/app/services/cli-transport/adapters/aider.ts`，
kind 声明为 `'aider' as never`），由调用方显式取 `createAiderAdapter` 工厂 —— 与 custom 段同一形态。
按 AGENT-COMPAT §8 P1-3 口径：**不抬升能力等级**。

| kind | binary | streaming | schema | resume | resumeFlag | cancel | steer | CLI 版本 | 能力证据（仓内相对路径） |
|------|--------|-----------|--------|--------|------------|--------|-------|----------|--------------------------|
| `aider` | `aider` | `plain-text` | `unsupported` | `none` | null | `local-kill` | `none` | 0.86.2 | `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-version.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-help.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-stdout.txt`、`src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-exitcode.txt` |

**声明侧证据路径（已修正）**：`aider.ts` 的声明原先用 `compatFixture('task-1797536908460_23/aider-...')`
拼接，按 `capability.ts` 的 `COMPAT_FIXTURE_DIR` 解析会指向不存在的目录（真实样例在
`__fixtures__/task-1797536908460_23/`，即本表证据列的路径）—— task_1797558052570_45 已改成
**完整仓内相对路径字面量**，与本表证据列逐字一致（脚本文档路径存在性校验逐条通过）。

**具名排除登记（task_1797897779014_23 · S2）**：aider 不在 `ADAPTER_CAPABILITY_DECLARATIONS`
七家表内，而「不在七家」这件事以前**没有任何机器可读的落点**（守卫只比七家 ⇒ 漏一家既不红也不可见）。
现已进 `src/app/services/cli-transport/adapters/capability-registry.ts` 的
`ADAPTER_CAPABILITY_EXCLUSIONS`：**具名 + 排除理由 + 它自己的能力声明**（排除理由落成机器可读事实 ——
aider `schema=unsupported`、`resume=none` ⇒ 无 schema / resume 探测面）。
契约测试按「adapters 目录下每个导出 `*_ADAPTER_CAPABILITY` 的文件」**穷举扫描**：谁有能力声明
谁就必须被登记（七家注册表 ∪ 具名排除名单），漏登记即红；`custom:<id>` 动态段同样在名单里。

### custom:<id>（动态段）

自定义注册（`custom:<id>`）的 adapter 由注册行动态构造（`src/app/services/cli-transport/adapters/custom.ts`），
能力口径由注册行本身推导（`describeCustomAdapterCapability`；P1-4 可选声明 stdinPayload /
responseSchemaDeclared / watchdogTimeoutMs）。形状见 `capability.ts` 的 `CustomAdapterCapability`。
不属内置合同，不在本表枚举。

## 7. 维护规则

1. 改任何一家的 argv / 输出模式 / schema 接线 ⇒ 必须同步改该家 `*_ADAPTER_CAPABILITY` 声明与本文 §3 行；
   `npm run check:compat-matrix`（= `node scripts/design/compat-matrix-check.mjs`）会红（声明 ↔ 本文逐字段对照）。
   改 MCP 工具面 / worker 白名单 / MCP 协议版本 ⇒ 同一脚本还会红（`docs/MCP-SPEC.md` 公布的件数与版本 ↔ 代码）。
2. 改 MCP 工具面 ⇒ 同 PR 改 `docs/MCP-SPEC.md` 的主面件数（§2.0.3 / §2.1 / §5.6）、本文 §1 三视图的
   「主面」行、并在 `docs/MCP-SPEC.md` §5.5 版本演进记录**追加**一行（只加不删）。
3. 改副驾白名单（`src/stratix-gateway/mcp/copilot.ts`）⇒ 同 PR 改本文 §1 三视图的「副驾面」行与
   `docs/MCP-SPEC.md` §2.0.3 / §5.6 的副驾行（脚本取**展开后**的有效件数；忘了加
   `...MEMO_MCP_TOOL_NAMES` 这类展开 ⇒ 公布数对不上 ⇒ 红）。
4. 发版改 `package.json` 的 `version` ⇒ 同 PR 改 `src/stratix-gateway/mcp/server.ts` 的 `MCP_SERVER_VERSION`
   与本文 §1 的两行版本号（脚本钉住三者同值；此前这两个号各自漂过 —— server 版本停在 `0.1.0` 而包已到 `0.1.2`）。
5. 改 MCP 协议版本的暴露面 ⇒ 同 PR 改本文 §1 的「MCP 协议版本暴露面」行与 `docs/MCP-SPEC.md` §5.6 的
   「协议版本暴露面」小段（脚本核对代码事实：暴露点只能有一个，且必须写在握手回执上）。
6. 新增内置家 ⇒ `BuiltinAgentKind` 词表、`CLI_ADAPTER_FACTORIES`、声明、注册表、契约测试、本文五处同动。
7. 本文不写「期望」，只写现状；证据状态分级（verified / documented / unknown / unsupported / blocked）
   的权威在 `src/app/services/cli-transport/manifest.ts`，本文不复制那套分级、不冒充。
8. 改任一家的能力等级（streaming / schema / resume / cancel / steer）或 manifest 的证据状态 ⇒
   **两侧同动**：`src/app/services/cli-transport/adapters/capability-registry.ts` 的声明 ＋
   `src/app/services/cli-transport/manifest.ts` 的静态证据表 ＋ 本文 §3 行。
   契约测试 `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` 按四个能力维度**双向**断言
   （① streaming ↔ machineEvents ② schema ↔ finalStructuredOutput ③ resume ↔ session
   ④ binary ↔ installSource），单边改即红（反向矩阵另立一份，不是正向的转置）。
9. 新增 adapter（自带 `*_ADAPTER_CAPABILITY` 声明）⇒ 必须登记进「七家注册表 ∪ 具名排除名单」
   （`ADAPTER_CAPABILITY_EXCLUSIONS`）并写清排除理由；漏登记 ⇒ 契约测试红。
   改 exclusion 名单 ⇒ 同 PR 改 §6 附录口径。
10. 新增 / 替换 fixture ⇒ 在该目录 README 的「文件清单」里标 `real-machine`（本机真机原始输出，
    一字未改）|`synthesized`（本仓自造的合成样例 / 探针脚本）。真机样例**一字未改**正是它存在的理由
    ⇒ 标注只能落在旁注（README），不能落在文件内容里；合成样例不许进能力声明 / manifest 的证据列
    （守卫逐条查）。
