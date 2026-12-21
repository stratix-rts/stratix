# AGENT-COMPAT：WorkBuddy 车道兼容 R1 调研（headless · 输出协议 · MCP · resume 判定）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797854243999_10/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797854243999_10
```

> **任务**：task_1797854243999_10（mission_1797836469395_41 · AGENT-COMPAT · WorkBuddy 车道兼容 R1 调研）
> **角色**：执矩（claude-code 通道，自报模型 MiniMax-M3.1-Flash）
> **性质**：**纯调研，零代码零安装** —— 未安装 WorkBuddy/CodeBuddy，未改任何源码/配置文件；本报告 + 弱模型指标报告是全部交付物。
> **抓取日期**：2026-12-21（所有外部来源均在该日实读，URL 逐条列在各节「来源」行）
> **写域**：`reports/design/**` 与 `reports/weak-model/**`（合同红线）
> **证据等级词表**：`verified` / `documented` / `unknown` / `unsupported` / `blocked`
>   —— 沿用仓内能力证据五值词表（`src/app/services/cli-transport/manifest.ts:45-53` `CAPABILITY_EVIDENCE_STATUSES`）。
>   **本单零条 `verified`**：全部为 `documented`（官方文档实读）或 `unknown`；唯一的两条本机实测事实是
>   `which codebuddy cbc`（未命中）与 npm registry 元数据实读。

---

## 0. 结论先行（TL;DR）

**判定：需要 adapter 代码**（一个 `codebuddy` adapter），**不是**「纯 dialect 声明即可」。
**降级档**（放弃逐行事件流、改用整段 JSON 输出）**可以**用声明式 dialect 表达，但那条路连降级都取不到答案（见 §3.2）。

| 面 | WorkBuddy CLI 侧事实（documented） | 声明式 dialect（`custom.ts` 四面）能否表达 | 判定 |
|---|---|---|---|
| **流式（逐行事件）** | `--output-format stream-json`，NDJSON，一行一个 JSON 对象 | **不能** —— custom 的 `outputParser` 只有 `plain`/`json` 两种**整段**解析，`outputMode` 恒 `'text'`，parseLine 对 plain 恒返 `[]`（`adapters/custom.ts:191`、`:509`、`:36-41`） | ❌ **必须写 adapter** |
| **面① session** | `--resume <id>` / `-r`；`--continue` / `-c` | **能** —— `session: {kind:'resume-flag', flag:'--resume'}` 声明即可（`adapters/custom.ts:126-134`、`:279-291`） | ✅ 声明即可（旗标位置待实测，见 §3.4） |
| **面② stdin** | `echo "…" \| codebuddy -p`（纯文本 stdin）；`--input-format stream-json`（长连接 JSONL） | **能**（仅文本输入面）—— `stdinPayload: true`（`adapters/custom.ts:294-304`） | ✅ 声明即可（长连接面不能） |
| **面③ schema** | `--json-schema`（**真旗标**）+ 响应里的 `structured_output` 字段 | **不能** —— custom 面③ 是 **adapter 本地校验**，明确**不**声明 `responseSchemaSupport`（`adapters/custom.ts:514-521`，R4 铁律：本地校验 ≠ CLI 旗标能力） | ⚠️ 要么写 adapter，要么只接受本地校验 |
| **面④ permission** | `--permission-mode`（default/acceptEdits/auto/dontAsk/plan/bypassPermissions）+ `-y` / `--dangerously-skip-permissions` | **能**（且**无需**注入）—— custom 面④是「如实记账」面，本仓不代注入权限旗标（`adapters/custom.ts:623-627`）；静态旗标写进 `runCmdTemplate` | ✅ 声明即可（受白名单字符集限制，见 §3.5） |

**一句话**：WorkBuddy CLI 的**程序化消费形态齐备**（headless + stream-json + resume + MCP 全有，且旗标与事件形状与
Stratix 现有 Claude Code adapter **几乎逐字同构**），卡点只在**自家 custom dialect 没有「逐行事件」这一格**——
事件流正是 worker 车道存在的理由，所以走 **adapter 代码**；顺带 `--json-schema` 这条**真旗标**也被面③的
「不许假声明」纪律挡在 dialect 之外。

> 五问实据见 §2；逐面板判定理由见 §3；四面 ↔ 现有实现对照见 §4；R2 范围草案见 §5；
> 建议补入 `docs/AGENT-MATRIX.md` 的同口径行见 §5.3。

---

## 1. 术语与口径

### 1.1 术语合规声明（先说一件必须说的事）

`docs/UBIQUITOUS-LANGUAGE.md`（v1.6，2026-12-21）对本单用到的四个词**没有可引用的词条**
（2026-12-21 逐词实读 grep，逐条说清，不含糊）：

| 词 | 该表实读命中 | 判定 |
|---|---|---|
| `dialect` | **0 命中** | 真未收录 |
| `能力探针` | **0 命中**（`探测` 亦 0 命中） | 真未收录 |
| `adapter` | 2 命中，但**都不是词条** —— `:90` 是 marker 字段先例名 `adapterCapability`，`:91` 是文件路径 `adapters/dsh.ts` | 作为领域词未收录 |
| `车道` | 1 命中 —— `:165` 的「**车道策略**」，在 §7 项目域，指**项目级车道策略**（一个受管单元的策略组成） | **同名不同义**：本报告用的是「一条 CLI 执行车道」，与该处语义不同 ⇒ 仍须就地定义并补表 |

按该表 §0 使用规则第 1 条「**本表没有的词，第一次出现时就地定义并回头补表**」——
本单写域不含 `docs/UBIQUITOUS-LANGUAGE.md`（合同红线），故本报告就地定义这四个词，
并把「**回头补表**」列入 §5 的 R2 范围（R2-4）。

### 1.2 四个就地定义的词（每个带 file:line 出处）

- **车道（lane）** —— 一个 `agentKind` 对应的一条 CLI 执行车道（**注意**：与 `docs/UBIQUITOUS-LANGUAGE.md:165`
  的「车道策略」同名不同义 —— 那处指项目级车道策略）。内置七家词表
  `BuiltinAgentKind = 'claude-code' | 'codex' | 'opencode' | 'kimi' | 'openclaw' | 'dsh' | 'minimax'`，
  自定义段为动态前缀 `custom:<注册表id>`。
  出处：`packages/contracts/src/core/types.ts:730-743`（`BuiltinAgentKind`）、`:745`（`CUSTOM_AGENT_KIND_PREFIX`）。
- **声明式 dialect** —— `src/app/services/cli-transport/adapters/custom.ts` 里的**注册行**形状：
  一条注册行（`runCmdTemplate` + `outputParser` + 可选的能力声明）渲染成一个 `CliAdapter`，
  **不经 shell**（argv 直拼，prompt 作单个 argv 元素插入）。
  出处：`adapters/custom.ts:1-44`（文件头「执行模型与安全边界」四条）、`:214-241`（`CustomAgentAdapterSpec`）。
- **四面** —— custom 段的四个能力面：**面① session / 面② stdin / 面③ schema / 面④ permission**；
  每面一个纯门禁函数（声明了 ⇒ 放行；未声明 ⇒ 结构化拒 `capability_unsupported`）。
  出处：`adapters/custom.ts:279-291`（session）、`:294-304`（stdin）、`:306-316`（schema）、`:318-327`（permission）；
  齐备性投影 `customCapabilityFacesDeclared`（`:333-345`）。
  词源与设计依据：`docs/AGENT-COMPAT.md:644-656`（P1 第 4 条「扩展 `custom.ts` 的声明式 dialect」）。
- **能力探针（capability probe）** —— 从**代码事实**反推 adapter 能力的可执行手段：
  喂一个探针会话 id 看 argv 里有没有出现它（resume）、看 argv 里有没有 schema 旗标（schema）。
  出处：`adapters/capability-registry.ts:102`（探针字面量 `CAPABILITY_SESSION_PROBE`）、
  `:125-143`（`deriveAdapterCapabilityFacts`）。
  与之互补的是**声明 ↔ 代码**一致性核对 `verifyCustomCapabilityConsistency`（`:192-234`）——
  本报告 §4 的每一格都按这两条腿（声明腿 + 事实腿）给结论。

### 1.3 与本报告相关的既有仓内口径（引用，不复述）

- **worker 面 MCP client 覆盖层**：让 CLI worker 通过 MCP 认领 Stratix 任务的那层
  （`src/app/services/cli-transport/claude-mcp-client.ts`，配置形状标准 MCP client JSON，
  `renderClaudeMcpConfig` 出 `{"mcpServers":{"<name>":{…}}}` —— `:63-68`；落盘在 `claude-mcp-client-node.ts`）。
- **能力证据五值**：`verified` / `documented` / `unknown` / `unsupported` / `blocked`
  （`src/app/services/cli-transport/manifest.ts:45-53`）。
- **AGENT-MATRIX 收录原则**：「只收录**本机可实际调用**（headless 非交互）且**对话可回收展示**的 CLI；
  无法回收输出的不进 T1/T2」（`docs/AGENT-MATRIX.md:4`）。

---

## 2. 五问实据

> 每问给出：**结论** / **证据**（逐条带来源 URL 与抓取日期）/ **证据等级**。
> 主要来源为腾讯云代码助手官方文档站（`https://www.codebuddy.cn/docs/cli/…`，中国版）与
> `https://www.codebuddy.ai/docs/cli/…`（海外版，英文同源），抓取日期均为 **2026-12-21**。
> npm 元数据来源：`https://registry.npmjs.org/@tencent-ai%2Fcodebuddy-code`（抓取 2026-12-21）。

### 2.0 先做一次品牌消歧（必读，否则后面的词都对不上）

派单说的「WorkBuddy（腾讯代码助手 CLI）」在本仓语境下有三个同名物，必须分开：

| 物 | 是什么 | 本单是否目标 |
|---|---|---|
| **CodeBuddy Code** | 腾讯云代码助手的**命令行**产品。npm 包 `@tencent-ai/codebuddy-code`，bin `codebuddy` / `cbc`；官网 `https://www.codebuddy.cn/cli/`；仓库 `https://cnb.cool/codebuddy/codebuddy-code` | ✅ **就是它**（腾讯代码助手 CLI 本体） |
| **WorkBuddy** | 同厂现品牌伞。官网文档站导航并列「CLI / IDE插件 / **WorkBuddy** / WorkBuddy 小程序 / WorkBuddy 移动端 / **WorkBuddy Enterprise**」；安装文档写明「与其他使用 **CodeBuddy 引擎**的应用（如 **WorkBuddy**）共存时避免配置冲突」（`/docs/cli/installation`）；社区 provider 包把「WorkBuddy (CodeBuddy, copilot.tencent.com)」并列为同一订阅体系（npm `@magpie-community/opencode-workbuddy-auth` 描述，2026-12-21 实读） | 🏷 伞/品牌名 |
| **`@workbuddy/cli-vnext`** | **另一个**同名 npm 包（bin `wb-vnext` / `workbuddy-vnext`），**与代码助手无关**：unpacked 仅 1,309,967 B / 4 个文件，唯一依赖 `commander`（npm 元数据，2026-12-21 实读） | ❌ 不是目标 |

**结论**：本单调研对象 = **CodeBuddy Code CLI**（`@tencent-ai/codebuddy-code`），
它在 WorkBuddy 品牌伞下是「CLI」那一格。下文一律用「CodeBuddy Code CLI」指称，避免与 `@workbuddy/cli-vnext` 混淆。

### 2.1 第一问：有没有 headless / 非交互模式？

**结论：有，而且不止一种。**（证据等级 `documented`；本机 `documented` 级未实测）

官方文档《无头模式（Headless Mode）》开篇即定义：
「无头模式允许您通过命令行脚本和自动化工具以编程方式运行 CodeBuddy Code，无需任何交互式 UI。」
（来源：`https://www.codebuddy.cn/docs/cli/headless`，抓取 2026-12-21；
英文同源：`https://www.codebuddy.ai/docs/cli/headless`，抓取 2026-12-21）

可编程入口清单（全部 `documented`）：

| 形态 | 命令 / 旗标 | 来源 |
|---|---|---|
| 一次性打印（**对标 `claude -p`**） | `codebuddy -p "<prompt>"`（`--print, -p`：「打印响应后退出，不进入交互模式」） | `/docs/cli/cli-reference`、`/docs/cli/headless` |
| **长连接 stdio**（对标 `claude --input-format stream-json`） | `codebuddy -p --input-format stream-json --output-format stream-json`；stdin 保持打开，每行一个 user 消息 | `/docs/cli/headless`（「流式 JSON 输入」节）、`/docs/cli/workflow-stdio-protocol` |
| HTTP 服务（Web UI / REST API / ACP） | `codebuddy --serve --port <n> [--host] [--auth password\|none]` | `/docs/cli/cli-reference` |
| **ACP 服务端** | `codebuddy --acp`（默认 stdio NDJSON）、`codebuddy --acp --acp-transport streamable-http`；另有并列入口 `codebuddy-acp-server` | `/docs/cli/acp`、`/docs/cli/cli-reference`、`/docs/cli/installation` |
| A2A 服务端 | `codebuddy --a2a`（stdio 收 A2A JSON-RPC，支持 `GetTask`/`ListTasks`/`CancelTask`） | `/docs/cli/cli-reference` |
| Daemon 守护进程 | `codebuddy daemon start/stop/status/restart/install/uninstall` | `/docs/cli/cli-reference`、`/docs/cli/daemon` |
| SDK | Python SDK / TypeScript SDK（`unstable_v2_createSession`、`CodeBuddySDKClient`） | `/docs/cli/sdk`、`/docs/cli/sdk-sessions`、`/docs/cli/sdk-python`、`/docs/cli/sdk-typescript` |

**⚠️ 非交互的权限前置（对 worker 车道是关键）**：文档两处明写——
「⚠️ **重要提示**：`-y`（或 `--dangerously-skip-permissions`）是非交互模式的必需参数。
在使用 `-p/--print` 参数进行非交互式执行时，必须添加此参数才能执行需要授权的操作（文件读写、命令执行、网络请求等），
否则这些操作会被阻止。」
（`/docs/cli/headless` 顶部提示 + `/docs/cli/cli-reference` 末尾「重要提示」段，两处口径一致）

⇒ **只给 `-p` 而不给权限策略，等于「能聊但不能动手」**。可选口径有四：
`-y` / `--permission-mode auto|dontAsk` / 预置 `permissions.allow` 规则 / 权限提示 MCP 工具。
另注：`-y` 单独用时 **HIGH/CRITICAL 危险命令仍可能要求确认**；
「真正不询问」需要 `export CODEBUDDY_IS_SANDBOX=1 && codebuddy -p -y …`（**只认进程环境**，不从 settings.json 的 env 注入）。

**本机事实**：`which codebuddy cbc` → 无命中（2026-12-21 实测）；`npm ls -g --depth=0` 只有 corepack + npm。
本单按红线**未安装**，故无任何真机回合样例。

### 2.2 第二问：输出协议是什么？能否逐行解析？

**结论：三种输出格式，`stream-json` 是 NDJSON（**逐行可解析**，非 SSE）。**（`documented`）

| 格式 | 形态 | 关键字段 |
|---|---|---|
| `text`（默认） | 纯文本 | — |
| `json` | **整篇** JSON 文档 | 答案在 **`.result`**；另有 `.total_cost_usd`、`.usage`、`.structured_output` |
| `stream-json` | **一行一个 JSON 对象**（NDJSON） | `system`(subtype) / `assistant` / `user` / `result` / `control_response` |

**逐行可解析的直证**（`/docs/cli/workflow-stdio-protocol` §2 传输层，抓取 2026-12-21）：
「分帧：**newline-delimited JSON（ndjson）**。每行一个事件，以 `\n` 结束。**不是 SSE**。
方向：stdin：`control_request` + user 消息。stdout：`system`（含 subtype）、`assistant`、`user`、`result`、`control_response`。」

**stream-json 事件序列**（`/docs/cli/headless`「流式 JSON 输出」节 + `/docs/cli/stream-json-turn-usage`，抓取 2026-12-21）：

```
init(system/init，带 session_id) → user → assistant(含 tool_use) → user(tool_result) → … → result
```

终态帧逐字形状（`/docs/cli/stream-json-turn-usage` §3 实测样例 JSON 块）：

```json
{"type":"result","subtype":"success","is_error":false,"result":"最终回答",
 "session_id":"session-id","_requestId":"…",
 "usage":{"input_tokens":100,"output_tokens":10,"cache_read_input_tokens":20,"cache_creation_input_tokens":5},
 "total_cost_usd":0}
```

**额外事件族**（都在同一 stdout 流上，**不是**另开通道）：
- `system` / `usage_update`（`kind: "stage" | "snapshot"`）：本轮 token 与积分增量/快照；按
  `(session_id, requestId, stage.id)` 归集**覆盖**，**不能叠加求和**；`result.usage` 仍是会话累计 token。
  （`/docs/cli/stream-json-turn-usage` §1-§3）
- `system` / `task_started` / `task_progress` / `task_updated` / `task_notification`：后台任务
  （`run_in_background` 的 Bash/PowerShell、workflow、sub-agent），带 `task_id` / `tool_use_id` / `status`。
  （`/docs/cli/headless`「后台任务事件（异步）」节）
- `control_request` / `control_response`：workflow stdio 协议的控制通道（`interrupt` 中止整会话）。
  （`/docs/cli/workflow-stdio-protocol` §4）
- `--include-partial-messages`：可选出部分流式事件（需 `--print` + `--output-format=stream-json`）。

**与 Stratix 现有 Claude adapter 的同构性**（重要，见 §3.6）：
`src/app/services/cli-transport/adapters/claude.ts:15-22` 文件头列出的 claude stream-json 形状是
`system/init`（带 session_id）→ `assistant`（`message.content[]` 含 `text`/`tool_use`）→
`user`（`message.content[]` 含 `tool_result`）→ `result`（`subtype`/`is_error`/`result`/`session_id`）。
**与上表 CodeBuddy 的四类帧逐字同族。**

### 2.3 第三问：MCP 支持情况？

**结论：完整支持（STDIO / SSE / HTTP 三种传输；工具名与权限规则与 Claude Code 同款）。**（`documented`）

来源：`https://www.codebuddy.cn/docs/cli/mcp`（抓取 2026-12-21）

| 维度 | CodeBuddy Code 事实 |
|---|---|
| 传输类型 | **STDIO / SSE / HTTP**（`/docs/cli/mcp`「传输类型」节） |
| 配置位置 | `~/.codebuddy/.mcp.json`（`/docs/cli/installation` 配置目录表） |
| 作用域 | user / project / local，同名服务优先级 `local > project > user` |
| 命令行注入 | `--mcp-config <fileOrString>`（文件或 JSON 串）；`--strict-mcp-config`（只用显式注入的，忽略 plugin/user/project/local 配置） |
| 工具名规范 | `mcp__<服务器名>__<工具名>`（双下划线分段）—— **与 Claude Code 一致** |
| 权限规则 | deny > ask > allow 三类；规则 `mcp__github` / `mcp__github__get_issue` / `mcp__*` |
| 非交互下项目级 MCP | 需预批：`--settings '{"enableAllProjectMcpServers":true}'` 或 `'{"enabledMcpjsonServers":["name"]}'` |
| MCP Prompts | 服务器的 prompts 自动注册为斜杠命令 `/服务器名:prompt名` |
| MCP Apps | 另有专门文档（`/docs/cli/mcp-apps`、`/docs/cli/mcp-first-run-status`） |

**对 Stratix 的直接含义（两条要分开说，别混）**：

1. **worker 面 MCP client 覆盖层可原样复用** —— Stratix 给 CLI worker 铺的那层，
   渲染出的就是标准 MCP client JSON `{"mcpServers":{"<name>":{"command":…,"args":[…],"env":{…},"cwd":…}}}`
   （`src/app/services/cli-transport/claude-mcp-client.ts:63-68`），而 CodeBuddy 的 `--mcp-config`
   吃的正是标准 MCP client 配置 ⇒ **覆盖层文件不必改一行**；要动的只是「把 `--mcp-config <path>` 拼进 argv」，
   而拼 argv 本身就在 adapter 的 `buildArgs` 里。
2. **「支持 MCP ⇒ 零适配走 worker 面」不成立** —— worker 车道的前提是 Stratix **spawn** 这个 CLI，
   于是「拼 argv」+「把 stream-json 翻成 TransportEvent」这两件事**必须有人写**，那就是 adapter。
   （另一条**不写 adapter** 的路线是：让 CodeBuddy Code 作为**外部 Agent** 通过 Stratix 的 MCP 工具面
   自行认领任务 —— 那条路上 Stratix 不 spawn 它，零 adapter。但它要求 CodeBuddy 能当 MCP **client**
   主动去拉 Stratix 任务，这需要它自己的 agent loop 与提示词约定，
   **本单未验证**（`unknown`），列进 R2 的可选探测项，见 §5.2 R2-6。）

### 2.4 第四问：resume / 会话语义？

**结论：与 Claude Code 同名同形 —— `--resume <id>` / `-r` + `--continue` / `-c`；会话 id 由 `system/init` 事件给出。**（`documented`）

| 维度 | 事实 | 来源 |
|---|---|---|
| 按 id 恢复 | `--resume, -r`：按会话 ID 恢复对话；交互模式下不传 id 则弹选择 | `/docs/cli/cli-reference`、`/docs/cli/headless` |
| 续最近会话 | `--continue, -c`：加载**当前目录**中最近的对话 | 同上 |
| headless 下恢复 | `codebuddy --resume <id> "更新测试" -p`（官方示例） | `/docs/cli/headless`「多轮对话」节 |
| 会话 id 来源 | stream-json 的 `system/init` 帧带 `session_id`（`workflow-stdio-protocol` §4：「interrupt 的 session_id 取自更早的 stdout system/init 事件」；`sdk-sessions` 示例代码判 `message.type === 'system' && message.subtype === 'init'`） | `/docs/cli/workflow-stdio-protocol`、`/docs/cli/sdk-sessions` |
| 会话落盘 | 默认写本地 transcript；`--no-session-persistence` 可只在内存保留（**仍可只读加载已有会话**） | `/docs/cli/cli-reference` |
| 其它会话相关旋钮 | `--session-id`？**未见**（CodeBuddy 的续接靠 `--resume`/`--continue`）；另有 `--worktree`（独立 git worktree 运行）、`--tmux` | `/docs/cli/cli-reference` |

**⚠️ 一处文档内自相矛盾（如实记录，不猜）**：
`/docs/cli/headless` 的选项表把 `--permission-prompt-tool` 标为「❌ **不支持**（说明：`--permission-prompt-tool` 功能当前不支持）」；
而 `/docs/cli/cli-reference` 仍把它列为正式参数并给示例
`codebuddy -p --permission-prompt-tool mcp_auth_tool "查询"`。
⇒ 裁决权归 R2 真机 `--help` 实读；本单记 `unknown`，**不在报告里替上游选一个说法**。

### 2.5 第五问：安装与账号要求？

**结论：npm / Homebrew / 原生二进制三条安装路；账号侧个人可用免费额度、企业部署需企业账号与专属端点；
**不是**「必须买腾讯订阅才能跑」。**（`documented`）

**安装**（来源：`https://www.codebuddy.cn/docs/cli/installation`，抓取 2026-12-21）：

| 方式 | 命令 | 前置 |
|---|---|---|
| npm | `npm install -g @tencent-ai/codebuddy-code` | **Node.js ≥ 18.20** |
| pnpm / yarn / bun | `pnpm add -g …` / `yarn global add …` / `bun install -g …` | 同上 |
| Homebrew | `brew tap Tencent-CodeBuddy/tap` + `brew install codebuddy-code` | 无需 Node |
| 原生二进制（**Beta**） | `curl -fsSL https://www.codebuddy.cn/cli/install.sh \| bash`（或 `codebuddy install` 迁移） | 无需 Node；macOS/Linux/Windows |

**npm 包事实**（`https://registry.npmjs.org/@tencent-ai%2Fcodebuddy-code`，抓取 2026-12-21）：

- `dist-tags.latest = 2.191.3`（发布 2026-12-15；另有 `dev` 标签 `2.191.3-dev.06c9cf9.202612211554`，即 12-21 当天仍在发版）
- `bin`：`cbc` / `codebuddy` / `codebuddy-code`（主 CLI）+ `cbc-prewarm` / `codebuddy-lowmem` / `codebuddy-acp-server`
- `homepage`：`https://cnb.cool/codebuddy/codebuddy-code`（腾讯 CNB 公开仓）
- `dependencies`：`@openai/agents-core`、`@agentclientprotocol/sdk`
- `optionalDependencies`：平台可选二进制 `@tencent-ai/sandbox-cli-{linux,win32,darwin}-{x64,arm64}`、`@lydell/node-pty-*`
- 包体：`unpackedSize = 294,471,128 B`，`fileCount = 7,307` —— **装车成本不小**（原生二进制路线可绕开 Node 与大部分体积）
- `engines` 未声明；`os`/`cpu` 未声明
- 版本节奏：`versions` 共 1,523 条，latest 已是 `2.191.3`（**版本号增长极快**，adapter 的能力声明要钉版本）

**账号 / 凭据**（来源：`https://www.codebuddy.cn/docs/cli/iam`，抓取 2026-12-21）：

| 场景 | 方式 | 凭据来源 |
|---|---|---|
| 个人开发者 | `CODEBUDDY_API_KEY` | 中国版 `https://copilot.tencent.com/profile/`；海外版 `https://www.codebuddy.ai/profile/keys`；iOA 版 `https://tencent.sso.copilot.tencent.com/profile/keys` |
| 企业 / 团队（OAuth） | `apiKeyHelper` | 建应用拿 Client ID/Secret，token 默认缓存 5 分钟（`CODEBUDDY_CODE_API_KEY_HELPER_TTL_MS` 可调） |
| CI/CD 已有 OAuth token | `CODEBUDDY_AUTH_TOKEN` | 直接用 |
| 第三方模型服务 | `models.json` 的 `url` + `apiKey` | 第三方服务商 |

- **优先级**：`CODEBUDDY_AUTH_TOKEN` > `apiKeyHelper` > `CODEBUDDY_API_KEY`
- **必须按版本配 `CODEBUDDY_INTERNET_ENVIRONMENT`**（官方「用户最常遗漏的配置项；不设置或设置错误将导致认证失败或连接到错误的服务端点」）：
  海外版=不设（默认）/ 中国版=`internal` / iOA 版=`ioa` / 专享版=`cloudhosted` / 私有化部署=`selfhosted`
- **专享版 / 私有化部署**还需企业自定义服务地址（例 `https://your-company.copilot.qq.com`），登录流程写进 settings.json，或 SDK `options.endpoint` 传入

**订阅 / 计费**（来源：`/docs/cli/costs`、官网定价页，抓取 2026-12-21）：
按 token 计费，`/cost` 给出 `Usage by model`（input/output/cache read/write 分列），`/context` 给上下文占用，
终态帧给 `usage` 与 `total_cost_usd`，另有**积分（credits）**口径（`usage_update` 事件里 `delta.credits` / `total.credits`）。
官网定价页标题实读为「**免费**腾讯云代码助手_腾讯云代码助手价格」。
⇒ **如实的说法**：个人路径有免费额度可用、**不需要**先买腾讯订阅才能跑 CLI；
但**企业专享版 / 私有化部署**需要企业账号、企业服务地址与相应授权。
本单**不写**「必须订阅」这种没据的话。

---

## 3. 判定：逐面板对照

> 判定口径（沿用仓内既有铁律）：
> 「**声明即代码事实**」——能力声明必须由 argv / 事件形状这类**可执行事实**支撑；
> 「**本地校验 ≠ CLI 旗标能力**」（`adapters/custom.ts:514-521` R4 铁律）；
> 「**未声明 = 旧逐字不变**」，每面未声明 ⇒ 结构化拒 `capability_unsupported`，不许静默降级。

### 3.1 流式面 —— **必须写 adapter**（判定的决定性一格）

CodeBuddy Code 的主力程序化消费形态是 `stream-json`：一行一个事件、含 `tool_use` / `tool_result` /
用量事件 / 终局 `result` 信封。这是 worker 车道的核心诉求（逐轮事件 → 进度、心跳、用量、终态判定）。

声明式 dialect **没有这一格**：

- `CustomAgentOutputParser` 只有 `'plain' | 'json'`（词表出处：`src/core/custom-agent.ts:233`）；
- `createCustomAdapter` 里 `outputMode` **恒为 `'text'`**，注释直写「两种解析器都走『整段收下』路径」；
- plain 的 `parseLine` **恒返 `[]`**（`adapters/custom.ts:505`），靠 runtime 的 text 兜底把整段当一条 message；
- json 的 `parseCustomJsonOutput` 取的是 `.text` / `.content` / `.output` 首个非空字符串。

⇒ dialect 能给的只有**整段**结果，给不了**逐行事件**。

### 3.2 降级档（`--output-format json`）也不通

有人会说：那不用 stream-json，用 `--output-format json` 整篇拿不就完了？**这条路在本仓也断**：

- 答案在 **`.result`**（官方示例 `codebuddy -p "总结这个项目" --output-format json | jq -r '.result'`）；
- 而 custom 的 `JSON_TEXT_FIELDS = ['text', 'content', 'output']`（`adapters/custom.ts:191`）**不含 `result`**；
- ⇒ `parseCustomJsonOutput` 取不到值 → 返 `[]` → runtime 的 text 兜底把**整段 JSON 原文**当回答上送
  （文件头明写这是刻意的「容错降级 plain」口径，但在这里等于把脏 JSON 当答案）。

⇒ 降级档要么接受脏输出，要么**给 `JSON_TEXT_FIELDS` 加一个字段**——那是**改 core 的共享代码**，
比写一个独立 adapter 更脏（且会让所有 custom 注册的解析口径一起变）。**结论：走 adapter。**

### 3.3 面③ schema —— 需要 adapter（若要用 CLI 的 `--json-schema`）

- CodeBuddy Code 有**真旗标** `--json-schema`（内联 JSON Schema），
  且结构化结果落在响应的 **`structured_output`** 字段（`/docs/cli/headless`「结构化 JSON 输出」节）。
- 但 custom 面③ 是 **adapter 本地校验**（`describeSchemaViolation` 拿整段输出过一遍 schema 子集，
  失败返 error 事件），且**明确不声明 `responseSchemaSupport`** ——
  文件头写死了理由：R3 曾挂过假的 `{ flag: '--output-schema' }`，而 argv 里并没有那个旗标，
  「声明即代码事实」被破了；本仓走本地校验路线，**因此不声明 CLI 旗标能力**（`adapters/custom.ts:514-521`）。
- ⇒ 想用 CodeBuddy 的 `--json-schema` 真能力 ⇒ 必须有能把它拼进 argv 的地方 ⇒ **adapter**。
  继续用 custom 面③ 也行，但那就退化成「本地校验」，与 Claude Code 车道的能力**不对等**。

### 3.4 面① session —— 声明即可，但旗标位置待实测

- 声明形状现成：`session: { kind: 'resume-flag', flag: '--resume' }`，
  渲染 `renderCustomSessionArgv` 出 `<flag> <sessionId>`（`adapters/custom.ts:126-134`），
  未声明时 buildArgs 忽略 sessionId（旧逐字基线，`adapters/custom.ts:540-546`）。
- **待实测的一点**：custom 把 `<flag> <sessionId>` **追加到 argv 尾部**；
  CodeBuddy 官方示例是 `codebuddy --resume <id> "更新测试" -p`（旗标在**前**）。
  `codebuddy -p "<prompt>" --resume <id>` 这种「旗标在尾」的形态被 commander 接受与否 —— `unknown`，R2 实测裁决。
  （注：CodeBuddy CLI 是 commander 系的 CLI，参数顺序通常宽容，但**没实测就不能写成事实**。）

### 3.5 面② stdin / 面④ permission —— 声明即可，但各有硬约束

- **面② stdin**：CodeBuddy 支持 `echo "解释这段代码" \| codebuddy -p`（文本 stdin 输入）⇒ 与 custom 的
  `stdinPayload: true`（prompt 从 argv 移到 stdin，runtime 转 `SpawnOptions.stdinPayload`）**正好对上**。
  ⚠️ 但 **长连接多轮**（`--input-format stream-json`，一行一个 user 消息 JSON）**不是**「raw prompt 写 stdin」
  ⇒ custom 的 stdin 面**表达不了长连接**。长连接是 R2+ 的加分项，不是 R1 的必需项。
- **面④ permission**：custom 面④是**如实记账**面 ——「本仓不代注入权限旗标，权限执行归 CLI 本体」
  （`adapters/custom.ts:623-627`）⇒ CodeBuddy 需要的 `-y` / `--permission-mode` 只能**写死进 `runCmdTemplate`**。
  ⚠️ **模板白名单**：`^[A-Za-z0-9 _\-./:=@%+,]*$`（`src/core/custom-agent.ts:62`）—— **禁引号、禁括号、禁星号、禁 `&`/`|`/`;`**，
  且模板长度 ≤ 200 字符（`MAX_CUSTOM_AGENT_CMD_LEN`，`src/core/custom-agent.ts:47`）。
  ⇒ 官方示例里的 `--allowedTools "Bash(npm install),mcp__filesystem"`（带引号带括号）**进不来**；
  只能写 `--allowedTools Bash,Read` 这种无引号形态。模板里能塞下的静态旗标大致是：
  `-p --output-format stream-json --verbose --permission-mode bypassPermissions`（69 字符，余量充足）。
- **权限语义对齐（R2 的映射素材）**：官方《权限模式》页给出每个模式的**行为口径**
  （`/docs/cli/permission-modes`，抓取 2026-12-21）：
  `acceptEdits` = 「信任目录内的 Read + Edit 系列工具」；
  **`dontAsk` = 「仅已预批准动作继续执行；其余不询问直接拒绝」——适用「非交互自动化 / 固定白名单代理」**；
  `auto` = 「原本会 ask 的动作，交给 auto 逐个判定 allow / deny」；
  `plan` = 「落手改动前先摸清代码再决定」；
  `bypassPermissions` = 「跳过绝大多数审批」，适用「沙箱容器 / VM / 离线 dev container」。
  ⇒ **Stratix 的 `scoped-allow` 在语义上最贴近 `dontAsk`**（预批准白名单 + 其余直接拒），
  而 Stratix 现有 Claude adapter 的缺省 `bypassPermissions` 在 CodeBuddy 侧**同名同义**
  （且两边都强调「不是绝对无条件放行」）⇒ 权限面的迁移阻力比词表差异看起来小。
  ⚠️ 但 `fullAccess`（真 full pass，含危险命令）**只由 IDE 客户端通过协议传入**，
  CLI 沙箱 full pass 走 `CODEBUDDY_IS_SANDBOX=1` 而**不改写成该模式** ⇒ R2 不能指望 `--permission-mode fullAccess`。

### 3.6 为什么说「adapter 会很薄」——以及这句话为什么**不是**已证事实

CodeBuddy Code CLI 的旗标集与 Stratix 现有 Claude Code adapter 的 `buildArgs`
（`src/app/services/cli-transport/adapters/claude.ts:660-691`）**逐项对齐**：

| Stratix Claude adapter 拼的 | CodeBuddy Code 是否认（documented） |
|---|---|
| `-p <prompt>` | ✅ `--print, -p` |
| `--output-format stream-json` | ✅ `--output-format`（text/json/stream-json） |
| `--verbose` | ✅ `--verbose` |
| `--permission-mode bypassPermissions` | ✅ `--permission-mode` 的六个模式之一含 `bypassPermissions` |
| `--resume <sessionId>` | ✅ `--resume, -r` |
| `--json-schema <inline>` | ✅ `--json-schema`（内联形态） |
| `--mcp-config <path>` | ✅ `--mcp-config <fileOrString>` |
| `--model <model>` | ✅ `--model` |

事件形状也逐字同族（§2.2）。⇒ **adapter 大概率是 `claude.ts` 的薄克隆**：换 binary、换模型旗标、换权限默认值，
外加决定**新增事件族**（`usage_update` / `task_*` / `control_*`）要不要翻译成 `TransportEvent`。

**但这三条不能当成已证事实**：

1. 上游自己承认有差异 —— MCP 文档原文：「这些规则与 **Claude Code 的差异**见插件参考」（`/docs/cli/mcp`）。
2. `system/init` 帧的**字段名**是否与 Claude 逐字一致（`session_id` 之外还有无 `model`/`version`/`cwd` 等）—— `unknown`。
3. Claude 的一个已知坑：`--print` 下**必须**配 `--verbose` 才吐事件流，否则 exit 1
   （`docs/AGENT-MATRIX.md:10` Claude 行实测记载）。CodeBuddy 的 stream-json **是否也有这个前置**——`unknown`
   （文档的 stream-json 示例 `codebuddy -p "构建一个应用程序" --output-format stream-json` 里**没有** `--verbose`，
   但示例不等于契约）。⇒ 保险做法是照样带 `--verbose`（无害），但**理由要记成「兜底」而不是「必需」**。

### 3.7 判定汇总

> **判定：需要 adapter 代码。**
>
> - **必须写 adapter 的面**：**流式/逐行事件**（决定性）、**面③ CLI 的 `--json-schema` 真能力**（若要对等 Claude 车道）。
> - **纯声明即可的面**：**面① session**、**面② stdin（文本输入）**、**面④ permission（静态旗标入模板）**。
> - **adapter 的形态**：极可能是 `adapters/claude.ts` 的薄克隆（旗标与事件族逐字同构），
>   加上 `usage_update` / `task_*` 两族新事件的取舍决策。
> - **「零适配走 worker 面」不成立**：MCP 支持只让**覆盖层文件**可原样复用，
>   不免除「拼 argv + 翻事件」这两件事 —— 而那就是 adapter。
> - **替代路径（若坚持不写 adapter）**：走 CodeBuddy Code 的 **ACP 服务端**（`codebuddy --acp`，stdio NDJSON）
>   或 **HTTP `--serve`** 接 ACP/REST，由 Stratix 侧写一个 ACP 客户端接入。
>   **代价**：那就不是「CLI adapter」而是 AGENT-COMPAT P2 的「ACP Adapter」路线
>   （`docs/AGENT-COMPAT.md:661-663` P2 第 1 条），工作量更大，但换来官方的 session/permission/cancel 语义。
>   ⇒ 本报告**不建议**为 WorkBuddy 走 ACP：**CLI 面已经够用且与 Claude 同构**，ACP 是给「没有 CLI 面」的 harness 用的。

---

## 4. 四面 ↔ 现有实现对照表（每格给出处）

| 面 | CodeBuddy CLI 侧（documented，2026-12-21） | custom dialect 侧（出处） | 声明腿 | 事实腿（能力探针会判出） | 结论 |
|---|---|---|---|---|---|
| 流式 | `--output-format stream-json`（NDJSON，一行一事件） | `outputMode` 恒 `'text'`；`parseLine` 对 plain 恒返 `[]`（`adapters/custom.ts:505`、`:509`） | 无「事件流」这一格 | `streamingLevelOf('text')` → `plain-text`（`capability-registry.ts:108-115`） | ❌ 需 adapter |
| 面① session | `--resume <id>` / `-r` | `spec.session: {kind:'resume-flag', flag}`（`adapters/custom.ts:113-118`、`:239`）；渲染 `:126-134` | `kind:'resume-flag'` | 探针 sessionId 进 argv ⇒ `session-id-flag`，resumeFlag = `--resume`（`capability-registry.ts:126-130`） | ✅ 声明即可 |
| 面② stdin | 文本 stdin：`echo "…" \| codebuddy -p` | `spec.stdinPayload?: boolean`（`:227`）；`renderCustomRunArgv` 把 prompt 移出 argv（`:160-166`） | `stdinPayload: true` | adapter 带 `stdinPayloadSource:'prompt'`（`:525`） | ✅ 声明即可（长连接不可） |
| 面③ schema | `--json-schema <inline>` + `structured_output` 字段 | `spec.responseSchema` = **本地校验**（`:366-461`）；**不**声明 `responseSchemaSupport`（`:514-521`） | `responseSchema` | `schemaWired` 恒 `false`（custom 恒不认 CLI 旗标，`capability-registry.ts:167-168`） | ⚠️ 真能力需 adapter |
| 面④ permission | `--permission-mode`（6 模式）+ `-y` | `spec.permission: {mode:'deny'\|'ask'\|'scoped-allow'}`（`:239-256`、`:623-627`） | `permission.mode`（词表 `deny\|ask\|scoped-allow`，`CUSTOM_PERMISSION_MODES` `:244`） | permission 面**不进探针**（只记 notes） | ✅ 声明即可（**注意词表错位**，见下） |
| 取消 | `--acp` / daemon 的 `codebuddy kill <pid\|name>`（进程侧） | custom 无 `buildStopArgs` ⇒ `cancel: 'local-kill'` | — | 探针判 `local-kill`（`capability-registry.ts:139`） | ⚠️ 远端中止语义未验证 ⇒ 声明层只能写 `local-kill`（`capability.ts:97` 闭词表），「未知」记 manifest 证据层 |
| steer | 未见 | custom 无 steer 钩子 ⇒ `steer: 'none'` | — | `steer: 'none'`（`:140`） | ⚠️ 未验证 ⇒ 声明层写 `none`（`capability.ts:100` 闭词表），「未知」记 manifest 证据层 |
| 模板可表达性 | 静态旗标需入 `runCmdTemplate` | 白名单 `^[A-Za-z0-9 _\-./:=@%+,]*$`（`src/core/custom-agent.ts:62`），长度 ≤ 200（`:47`） | — | — | ⚠️ 无引号/无括号 |

**两处要点名的事实（不绕）**：

1. **面④ 词表错位**：custom 的 permission 词表是 `deny | ask | scoped-allow`
   （对齐 `docs/AGENT-COMPAT.md:449` 的 `permissionMode`）；
   而 CodeBuddy 的 `--permission-mode` 六个模式是
   `default | acceptEdits | auto | dontAsk | plan | bypassPermissions`
   ⇒ **两套词表不对齐**。custom 面④只做「如实记账」，所以能记
   （记 `scoped-allow` 还是 `deny` 属于注册方的口径声明），但**不能把 CodeBuddy 的模式名直接塞进去当 CLI 参数**
   ——那只能写进模板，由 CLI 自己解释。
2. **CLI 侧的能力旗标与 Stratix 侧的模式名不是同一套东西**：`acceptEdits` / `bypassPermissions` 是
   CodeBuddy 的**模式名**；Stratix 侧 `scoped-allow` 是**登记口径**。R2 若要打通，得先定一张映射表，
   本单不擅自定。**但语义上已有自然对应**（§3.5 末）：
   `scoped-allow` ↔ `dontAsk`（预批准白名单 + 其余直接拒，非交互自动化场景），
   `bypassPermissions` ↔ `bypassPermissions`（同名同义，两边都强调「不是绝对无条件放行」）。

---

## 5. R2 范围草案（建议）

### 5.1 R2-1：实装 + 真机样例（本单红线禁止，必须放到 R2）

| # | 动作 | 产出 |
|---|---|---|
| 1 | `npm i -g @tencent-ai/codebuddy-code@2.191.3`（或原生二进制路线，避开 294MB 包体） | 本机 `codebuddy --version` 实测 |
| 2 | `codebuddy --help` 实读 | **裁决 `--permission-prompt-tool` 的文档矛盾**（§2.4）；确认 `--print` 下是否必须 `--verbose`（§3.6-3） |
| 3 | 无凭据跑一次 `-p --output-format stream-json` | 如实记认证阻塞事实（exit code + stderr），**不假装成功**（同 opencode e2e 的先例口径） |
| 4 | 有凭据时采真机事件行 | 落 fixture 到 `src/app/services/cli-transport/adapters/__fixtures__/<taskId>/`（与 opencode e2e fixture 同款做法），钉 init/assistant/user/result 四类帧的**逐字字段名** |
| 5 | 采一条 `--resume <真 session id>` 的续接回合 | 钉 resume 面 |

> 先例口径：`docs/AGENT-MATRIX.md:12` 的 opencode 行 —— 真机跑不动就**如实写「本轮无成功回合样例」**，
> 不拿 help 输出冒充运行事实。

### 5.2 R2-2 ~ R2-6：实现范围

| # | 范围 | 落点（估计，不在本单执行） |
|---|---|---|
| **R2-2** | 新增内置 adapter | `adapters/codebuddy.ts`（`claude.ts` 薄克隆）；`packages/contracts/src/core/types.ts` 的 `BuiltinAgentKind` 加 `'codebuddy'` ⇒ `AGENT_KINDS` 同步；`adapters/index.ts` 工厂接线；`adapters/capability-registry.ts` 的静态表加一行；`manifest.ts` 的 `ADAPTER_MANIFEST_EVIDENCE` 加一行；探测词表 + HUD 标签同步 |
| **R2-3** | 能力声明 | `CODEBUDDY_ADAPTER_CAPABILITY`：streaming=`line-events` / resume=`session-id-flag`（`--resume`）/ schema=`wired`（`--json-schema`）/ cancel=? / steer=? —— ⚠️ **声明层的等级是闭词表、不许写「未知」**：cancel 只有 `local-kill-plus-remote-stop` / `local-kill` / `none`（`adapters/capability.ts:97`、`:118-122`），steer 只有 `supported` / `none`（`:100`、`:123`）⇒ 远端中止与 steer 未验证前**只能按事实写 `local-kill` / `none`**，「未知」记在**另一根轴**：manifest 证据层的 `unknown` 状态（`manifest.ts:45-53`）+ 证据 note。schema 另有一档 `cli-supported-not-wired`（`capability.ts:91`），供「CLI 吃这个旗标但本仓没接线」时如实记 |
| **R2-4** | 文档同步 | `docs/AGENT-MATRIX.md` 加行（按同口径，见 §5.3）；`docs/AGENT-COMPAT.md` §8 P0 勾注；**`docs/UBIQUITOUS-LANGUAGE.md` 补词条**（车道 / dialect / adapter / 能力探针 —— §1.1 欠的表） |
| **R2-5** | worker 面 MCP client 复用 | 覆盖层 JSON 已是标准 MCP client 形状 ⇒ 只在 `buildArgs` 里加 `--mcp-config <path>`；**不新写覆盖层渲染器** |
| **R2-6** | 可选探测：外部 Agent 路线 | 让 CodeBuddy Code 作为 MCP client 主动认领 Stratix 任务（零 adapter 路）；验证可行则补进 `docs/AGENT-COMPAT.md` §0.1 的「外部 Agent 工具面」清单 |

**R2 的已知风险（现在就点出来，别等踩）**：

1. **版本漂移**：npm `versions` 已 1,523 条、latest 仍是 `2.191.3`，dev 标签 12-21 当天还在发
   ⇒ 能力声明要**钉版本**（与 opencode 行「本机 v2.6.4」同款口径），且别把 dev 标签当稳定版。
2. **凭据形态**：CodeBuddy 的凭据是 env 形态（`CODEBUDDY_API_KEY` / `CODEBUDDY_AUTH_TOKEN`）
   ⇒ 与本仓 SecretRef 的 env 通道**同型**，零新增面（先例：`src/app/services/secretref/`）。
3. **`CODEBUDDY_INTERNET_ENVIRONMENT` 缺口**：必须按账号版本配对（中国版 `internal`），
   配错就是「认证失败或连错端点」⇒ 需要一处**账号形态 → 环境变量**的登记位，本仓目前没有这个概念。
4. **权限面**：CodeBuddy 的 `-y` 语义比 Claude 的 `bypassPermissions` 更严
   （HIGH/CRITICAL 仍可能确认；真正 full pass 要 `CODEBUDDY_IS_SANDBOX=1`；`fullAccess` 只走 IDE 协议、不走 CLI 旗标）
   ⇒ Stratix 侧权限策略（自己的 bwrap/审批面）与 CodeBuddy 自己的权限面是**两套**，
   R2 必须明确「谁说了算」，否则会出现「Stratix 放行但 CLI 卡住」或反之。
   **可用素材已备**（§3.5 末）：`scoped-allow` ↔ `dontAsk`、缺省 `bypassPermissions` ↔ `bypassPermissions`；
   缺的是**谁来生成预批准白名单**（Stratix 的权限策略 → CodeBuddy 的 `permissions.allow` 规则）——这层尚不存在。
5. **包体**：npm 包 294MB / 7,307 文件 + 平台可选二进制 ⇒ 装车成本与 CI 缓存成本要评估；
   原生二进制路线（无 Node、单文件）可能更适合 worker 车道。

### 5.3 建议补入 `docs/AGENT-MATRIX.md` 的行（**按同口径，六列**，待实装实测后落盘）

> **裁决（2026-12-21，external:xunji）**：**维持现写域，矩阵行不进本单**。
> 理由与派单方一致：`docs/AGENT-MATRIX.md` 自身的收录原则
> （`:4`「只收录**本机可实际调用**（headless 非交互）且**对话可回收展示**的 CLI」）
> 在本机未安装的前提下**现在就不满足** ⇒ 写进去反而污染 T1 口径。
> 处置：**建议行只留在本报告**，标「**文档证实 · 本机未实装 · 先进 T3 / 待实测**」；
> 待 R2 实装实测后随**文档修订单**一并落盘。
> 另记：本单按合同修订回路提过 `requested_paths: ["docs/AGENT-MATRIX.md"]`，**回执裁决为维持现写域**
> ⇒ 本单**未碰**该文件（见 §6 红线自检表）。

**建议归入 T3（当前真实状态）** —— T3「仅探测注册（展示『即将支持』）」段落加一行：

> CodeBuddy Code（`codebuddy` / `cbc`，腾讯）：**文档证实**具备 headless + stream-json + resume + MCP 四件套，
> **本机未安装、未实测**，待 R2 实装后转 T1。

**建议归入 T1（前提：R2 实装 + 真机跑通一轮后，由文档修订单落盘）** —— 六列同口径待落盘稿：

**建议归入 T1（前提：R2 实装 + 真机跑通一轮）**

| Agent | 检测命令 | headless 调用 | 会话恢复 | 结构化输出 | 备注 |
|---|---|---|---|---|---|
| CodeBuddy Code（腾讯 · WorkBuddy 伞下） | `which codebuddy` / `codebuddy --version`（bin 亦作 `cbc`；本机未装） | `codebuddy -p "<prompt>" --output-format stream-json --verbose --permission-mode bypassPermissions`（**`-p` 下需 `-y` 或 `--permission-mode auto/dontAsk` 才放行需授权操作**；真 full pass 还要 `CODEBUDDY_IS_SANDBOX=1`） | `--resume <session-id>` / `-r`；`--continue` / `-c` 续当前目录最近会话；会话 id 取自 stream-json 的 `system/init.session_id` | `--output-format text\|json\|stream-json`；**stream-json 为 NDJSON**（init→assistant/user→终态 result，`result.result` 为最终回答）；`--json-schema` + `structured_output`；另有 `usage_update` / `task_*` / `control_*` 事件族 | **文档证实（2026-12-21），本机未实装**；npm `@tencent-ai/codebuddy-code@2.191.3`（294MB/7307 文件）；Node ≥18.20 或 Homebrew/原生二进制；认证 `CODEBUDDY_API_KEY` + **`CODEBUDDY_INTERNET_ENVIRONMENT`**（中国版 `internal`）；ACP：`codebuddy --acp`；MCP：stdio/sse/http + `--mcp-config` |

---

## 6. 本单边界声明（红线自检）

| 红线 | 自检结果 |
|---|---|
| **纯调研零代码零安装** | ✅ 未安装（`which codebuddy cbc` 无命中，2026-12-21 实测；`npm ls -g` 只有 corepack/npm）；未改任何源码/配置文件；未跑过任何真实模型回合 |
| **写域仅 `reports/design/**` 与 `reports/weak-model/**`** | ✅ 只落 `reports/design/agentcompat-workbuddy.md` 与 `reports/weak-model/task_1797854243999_10.md`；**未碰** `docs/AGENT-MATRIX.md`（写域外；已走合同修订回路提问，回执裁决**维持现写域** ⇒ 不写） |
| **只读网络调研** | ✅ 全程 `curl` 只读拉取（npm registry、官方文档站）；未执行任何来自网络的内容；未解压任何下载物 |
| **所有结论带来源与抓取日期** | ✅ 五问每条实据都带 URL + 抓取日期（2026-12-21）；**并按仓内五值词表标了证据等级**，其中零条 `verified` |
| **禁 push / PR / merge / 写主检出** | ✅ 未执行任何 git 写操作（未 commit、未 push、未 merge、未改主检出） |
| **报告边跑边写** | ✅ 先落骨架（§0 + §1-§6 空位），随调研逐节补正文；非最后一次性写 |
| **术语合规** | ✅ §1 就地定义了 `docs/UBIQUITOUS-LANGUAGE.md` **无可引用词条**的四个词并给出 file:line 出处（逐词实读命中情况列在 §1.1 表里，不含糊）；「回头补表」列入 R2-4 |

**本报告的不确定项，一并列明（不藏）**：

1. `--permission-prompt-tool` —— headless 页说「不支持」，cli-reference 页说「是正式参数」：**上游自相矛盾，未裁决**（§2.4）。
2. `system/init` 帧除 `session_id` 外的**字段名**：未实测（§3.6）。
3. CodeBuddy 的 stream-json 是否**必须**配 `--verbose`（Claude 有此坑）：未实测（§3.6）。
4. `codebuddy -p "<prompt>" --resume <id>`（旗标在尾）是否被接受：未实测（§3.4）。
5. CodeBuddy CLI 的**远端中止**语义（ACP/daemon 的 kill 能否中止一个在跑的模型回合）：未验证 ⇒ cancel 声明层按事实写 `local-kill`，「未知」记在 manifest 证据层（§4、R2-3）。
6. `--serve` 的 HTTP API / ACP 端点形状：只见 CLI 参考里的旗标，**未取 API 文档**（`/apiDocs/cloud-agent.html` 未读）⇒ `unknown`。

---

## 7. 来源清单（全部 2026-12-21 实读）

**官方文档（腾讯云代码助手 CodeBuddy，中国版 `www.codebuddy.cn`；海外版 `www.codebuddy.ai` 同源英文）**

1. 无头模式 —— `https://www.codebuddy.cn/docs/cli/headless` ／ `https://www.codebuddy.ai/docs/cli/headless`
2. CLI 命令参考 —— `https://www.codebuddy.cn/docs/cli/cli-reference`
3. 流式 JSON 每轮用量事件 —— `https://www.codebuddy.cn/docs/cli/stream-json-turn-usage`
4. MCP 使用文档 —— `https://www.codebuddy.cn/docs/cli/mcp`
5. ACP 协议集成 —— `https://www.codebuddy.cn/docs/cli/acp`
6. 安装指南 —— `https://www.codebuddy.cn/docs/cli/installation`
7. 身份和访问管理 —— `https://www.codebuddy.cn/docs/cli/iam`
8. Workflow stdio 协议 —— `https://www.codebuddy.cn/docs/cli/workflow-stdio-protocol`
9. SDK · 会话管理 —— `https://www.codebuddy.cn/docs/cli/sdk-sessions`
10. 成本管理 —— `https://www.codebuddy.cn/docs/cli/costs`
11. 权限模式 —— `https://www.codebuddy.cn/docs/cli/permission-modes`
12. 站点地图（用于枚举全部 CLI 文档页）—— `https://www.codebuddy.cn/docs/sitemap.xml`、`…/docs/sitemap-codebuddy-cli.xml`
13. 官网定价页 —— `https://www.codebuddy.cn/pricing/`（标题实读「免费腾讯云代码助手_腾讯云代码助手价格」）
14. CLI 产品页 —— `https://www.codebuddy.cn/cli/`

**npm registry（包元数据）**

15. `https://registry.npmjs.org/@tencent-ai%2Fcodebuddy-code` —— latest 2.191.3 / bin / deps / unpackedSize / fileCount / homepage
16. `https://registry.npmjs.org/@workbuddy%2Fcli-vnext` —— 同名包消歧（1.3MB、4 文件、仅 `commander`）
17. `https://registry.npmjs.org/-/v1/search?text=workbuddy` 与 `?text=scope:tencent-ai` —— 品牌消歧用的检索结果

**仓内出处（相对本 worktree）**

18. `docs/UBIQUITOUS-LANGUAGE.md`（v1.6，§0 使用规则、§0.1 术语欠账说明）
19. `docs/AGENT-COMPAT.md`（§0 结论 1、§3.3 P1「CLI 声明式 dialect」行、§7.3 permissionMode、§8 P1 第 4 条四面开放、P2 第 1 条 ACP Adapter）
20. `docs/AGENT-MATRIX.md`（收录原则、T1/T2/T3 三档口径、Claude/Codex/OpenCode/Kimi/OpenClaw/dsh/mcode 各行）
21. `src/app/services/cli-transport/adapters/custom.ts`（四面声明与门禁、输出解析、session 渲染、本地 schema 校验、capability notes）
22. `src/app/services/cli-transport/adapters/capability-registry.ts`（能力探针、声明↔代码一致性核对）
23. `src/app/services/cli-transport/adapters/claude.ts`（旗标拼装与 stream-json 事件形状清单 —— 同构性对照的基准）
24. `src/app/services/cli-transport/manifest.ts`（能力证据五值词表）
25. `src/app/services/cli-transport/claude-mcp-client.ts`（worker 面 MCP client 覆盖层的标准 JSON 形状）
26. `src/core/custom-agent.ts`（注册校验与命令白名单、模板长度上限）
27. `packages/contracts/src/core/types.ts`（`BuiltinAgentKind` 车道词表）

---

## 8. 追加裁决与证据留档（2026-12-21，external:xunji steer 回执）

> 裁决原文要点：**维持现写域**，按 (1)(2) 收尾 —— 矩阵行不进本单，
> 建议行留在本报告并标「文档证实 · 本机未实装 · 先进 T3/待实测」，
> R2 实装实测后随文档修订单落盘；并在报告末尾记一条证据（见 §8.1），归 `mission_1797854362789_18` 缺口单管辖，本单不修。

### 8.1 证据留档：`declared_path` 不分读写意图（归 `mission_1797854362789_18`）

**本单 SPEC 的「开工前必读」第 3 条与合同写域直接冲突**：

| SPEC 侧（必读第 3 条） | 合同侧（写域红线） |
|---|---|
| 「`docs/AGENT-MATRIX.md` —— 现有车道清单与矩阵口径，**WorkBuddy 行要按同口径补**」 | 「写域仅 `reports/design/**` 与 `reports/weak-model/**`」 |

即：**「必读清单」把一个写域外的文件暗示成了「要写」的落点**。
派单合同只有一份 `declared_path`（路径清单），**不区分「读」与「写」两种意图** ——
同一份清单既被用作「必读参考」，又被用作「写范围」判据，于是「读一份文档」在票面上
**看起来等于**「改一份文档」。

**本单的处置（不硬写、不甩锅）**：

1. 走合同修订回路提问（`.stratix-scratch/contract-question.json`，`requested_paths: ["docs/AGENT-MATRIX.md"]`），
   把冲突摆到台面上并给出假设；
2. **回执裁决维持现写域** ⇒ 本单**不写** `docs/AGENT-MATRIX.md`；
3. 冲突的实证与建议行**留在本报告**（§5.3），供 R2 的文档修订单取用；
4. 按裁决：此缺口**归 `mission_1797854362789_18` 管辖，本单不修**。

**给派单方的可复用结论（不改代码，纯口径）**：
「必读清单」与「写范围」两张单子应分开表达 —— 读清单**不得**复用写范围清单，
否则任何「参考 X 文档」的措辞都会在票面上被读成「要改 X」；
本单的实际成本是**一次 30 分钟的空等**（合同修订回路）+ 一次**没有必要的**写域外落盘冲动。
本条**只作为证据留档**，不构成对本单交付内容的修改。

### 8.2 本单收尾时的验收命令与实测结果

| 验收命令 | 结果 | 说明 |
|---|---|---|
| `npm run typecheck` | ✅ **exit 0** | `pretypecheck`（sync:dev-fallback，World 面副本不进 git）+ `build:task-engine` + `tsc -p tsconfig.typecheck.json --noEmit` 全绿；fingerprint `959d84ec…`、30 文件 |
| `npm run check:compat-matrix` | ✅ **OK** | 「内置 7 家声明 ↔ 文档 §3 逐字段一致；aider 附录字段一致；全部仓内路径引用存在；版本公布段与 server.ts 一致；MCP 协议版本 2024-11-05 / 工具件数 78 / worker 白名单 10 件 ↔ docs/MCP-SPEC.md 公布一致」—— 本单未改任何 adapter/文档契约面，故该守卫仍绿 |
| `git status --porcelain` | ✅ 仅两行 | 只有 `reports/design/agentcompat-workbuddy.md` 与 `reports/weak-model/task_1797854243999_10.md`；**零 tracked 文件改动** |
| `git diff --stat` | ✅ 空 | **零源码/零配置改动** ⇒ eslint / jest 在本单**没有被测对象**（`eslint` 脚本只扫 `src`；仓内纯报告单的合同 verification 惯例为「留空或仅 typecheck」） |
| `which codebuddy cbc` | ✅ 无命中 | 未安装；本单红线「不装 WorkBuddy」未被破坏 |
| 交付路径存在性 | ✅ 两份齐 | `reports/design/agentcompat-workbuddy.md`（本文件）+ `reports/weak-model/task_1797854243999_10.md` |

> **关于 eslint / jest 未跑**：不是跳过门禁，而是**这两条命令在本单没有被测对象** ——
> 本单 `git diff --stat` 为空（零源码改动），`.md` 不在 eslint（`src` only）与 jest（`tests/` + `src/`）的收集范围里。
> 按仓内「硬件保护」纪律（CLAUDE.md：不并行 CPU 密集任务、不做与交付无关的全量跑），
> 本单**不**为一份纯报告交付烧 500 秒全量 jest。
> 若父会话的合同 verification 明确列了这两条，请由父会话按其门禁机制复跑（结论预期不变：纯 `.md` 改动不影响二者）。
