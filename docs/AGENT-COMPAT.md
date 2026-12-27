# Stratix 如何兼容市面各种 Agent

> 调研日期：2026-12-04
>
> 范围：OpenClaw、主流 coding Agent CLI、MCP / ACP / A2A / Agent SDK、Omarchy 操作系统层，以及 Stratix 的适配器落地设计。
>
> 性质：调研与建议，**不是已实现能力清单，也不要求另起一套 Stratix 业务框架**。
>
> 基线落地进展（@since task_1797444860067_17）：本篇自 `docs/product-atlas` 分支（bfd7f5da）落回 master 工作区；
> §8 P0 第 1/2/3/6 条已有首批落地，逐条进展见该节勾选注记（其余条目与全文未动）。

## 0. 结论先行

1. **Stratix 最广兼容面的入口应是 MCP Server，执行入口应是统一 Agent Adapter。** 外部 OpenClaw、Claude Code、Codex 等通过 Stratix MCP 工具派单、等待和读取结果；Stratix 内部再通过 Adapter 调用各家 CLI。MCP 负责工具与上下文，不应被误当成通用 Agent 生命周期协议。
2. **不要重写现有 CLI transport。** `src/app/services/cli-transport/` 已有纯适配器、统一事件、会话 id、总超时、空闲超时、输出预算和进程树回收；应在其上补能力探测、授权、结构化结果和持久会话，而非重新发明一套平行协议。
3. **OpenClaw 最值得借鉴的是分层，而不是某个 argv。** 将 Provider、Model、Runtime、Channel 分开；区分一次性 CLI backend、完整外部 harness/ACP、内嵌 SDK；把 `accepted`、执行终态、结果消费和外部投递分成不同事实。
4. **Claude Code / Codex 先做深度适配，Kimi / OpenCode 随后，Gemini 安装后验证，Aider 只做文本型补充。** Claude 与 Codex 同时有机器事件和最终 JSON Schema 能力；Kimi 与 OpenCode 有事件流，但最终结构需要 Stratix 校验；Aider 不应被包装成“完整 MCP/流式 Agent”。
5. **ACP 比 A2A 更接近 Stratix 的外部 coding harness 需求。** 需要持久会话、权限、steer、取消和线程控制时，可新增 ACP Adapter；一次性任务继续走现有 CLI 即可。
6. **A2A 不作为单机内部骨干。** 首版可以明确不支持；出现真实的外部独立 Agent 服务接入需求时，按 **P2 可选 A2A Client、P3 A2A Server** 落地。没有理由为本机 CLI 子进程再包一层 A2A Server。
7. **Omarchy 上“复用安装与登录”，不要再管一份平行账号和 token。** Stratix 保留跨平台适配接口与显示用账号元数据；实际登录由原 CLI / Omarchy 管理。不得直写 Omarchy registry，也不得把 hidden 的 `account exec/home/state/transfer` 当稳定公共 API。
8. **Omarchy 不是 Stratix 的 headless 执行协议。** `omarchy agent prompt` 是终端启动器，且启动器会给部分 Agent 附加自动批准参数。自动化仍应调用受控的 CLI/ACP Adapter，并使用 Stratix 自己的权限、超时与审计策略。
9. **复用本机订阅不等于复制凭据。** 优先让子进程使用原 CLI 已登录状态；Stratix 自有 MCP/远程服务凭据才进入 SecretRef。不得从 Claude/Codex/Omarchy 私有存储提取 token 再保存一份。
10. **结果必须回到同一个任务事实源。** 复用 `TaskResultEnvelope`、批量视图、等待接口和会话/审计记录；worker、reviewer、driver 只是不同职责，不应各建一套结果数据库。

---

## 1. 证据口径与代码快照

### 1.1 标记

- **实测**：本机执行了 `command -v` / `--version` / `--help`、只读元数据命令或读取本机文件。
- **文档证实**：指定文档明确说明。
- **未验证**：未安装、未运行端到端模型调用，或仅看到设计/帮助而未证明运行行为。
- **建议**：本文面向 Stratix 的设计判断，不代表上游项目作出了相同承诺。

本次没有登录、安装、升级、修改 Agent 配置、读取 secret 值或发起需要凭据的模型任务。CLI 的 JSON 事件兼容性仍需后续用固定版本样例做端到端验收。

### 1.2 Stratix 工作树存在差异，不能混写

| 路径 | 分支 / 提交 | 本次看到的相关事实 |
|---|---|---|
| `/home/hotjp/Work/stratix` | `feat/task-timeout` @ `5466e828` | 有 `cli-transport` 和 MCP 基础设施；**没有** `src/app/services/eval-optimize-agent.ts`。 |
| `/home/hotjp/Work/stratix-eval-loop` | `feat/eval-optimize-loop` @ `eddcaf46` | 有结果信封、driver 模型、worker/reviewer CLI 适配器与评估-优化循环。 |
| `/home/hotjp/Work/stratix-driver-confirm` | `feat/driver-confirmation` @ `95bc648e`，另有未提交改动 | 在上述能力上增加活跃 driver 确认；本文只读参考。 |

因此，下文提到 `eval-optimize-agent.ts`、结果信封和 driver 时，代码路径默认指 **`stratix-driver-confirm` 工作树**；提到现有 CLI transport 时，也对照了主工作树。落地前必须以目标合并分支重新核对，不应假设这些改动已全部进入 master。

### 1.3 已有设计与实现不能混同

`docs/protocol/ADP_v1.md` 是“草案冻结”的设计文档，定义 Manifest、Envelope、Session、Permission 和错误模型；但本次检查中 `src/stratix-adp/`、`src/stratix-adapters/`、`src/stratix-discovery/` 均不存在。它是可复用的设计输入，**不是现有可调用模块**。

---

## 2. Stratix 现有基础与缺口

| 已有基础 | 代码位置 | 可复用点 | 主要缺口 |
|---|---|---|---|
| CLI 纯适配器 | `src/app/services/cli-transport/transport.ts`、`adapters/*.ts` | `buildArgs`、`parseLine`、`parseStderrLine`、`prepare`；进程生命周期与厂商解析分离 | 缺显式 capability / auth / protocol version 描述；部分适配器未跟上本机新版本能力 |
| 统一运行时 | `cli-transport/runtime.ts`、`node-process.ts` | `AsyncIterable<TransportEvent>`、AbortSignal、总/空闲超时、输出预算、stderr 有界、POSIX/Windows 杀树 | 需要权限中继、背压、终态收据、清理升级和跨重启 reconciliation |
| 内置与自定义 Agent | `adapters/index.ts`、`adapters/custom.ts`、`core/custom-agent.ts` | **内置七家** Adapter（aider / `custom:<id>` 不在七家词表内，见 §8 P0-2 的「具名排除」口径）；自定义 argv 不经 shell，字符白名单且渲染时复验 | 自定义模型缺会话/权限/流式能力声明，不能把所有 CLI 都降为同一最低能力 |
| 安装探测 | `src/app/services/agent-detector.ts` | `which + --version`、10 秒超时、逐条回调；区分 not-installed / timeout / failed | 还需安装来源（Omarchy/mise/系统包）、真实启动路径、认证状态和版本兼容矩阵 |
| 外部 Agent 工具面 | `src/stratix-gateway/mcp/server.ts`、`tools/`、`envelope.ts` | stdio + HTTP，共用工具注册表；成功/失败信封、`isError`、结构化回执和 poll/next | 当前握手固定 `2024-11-05`，HTTP 仅 POST JSON、无 SSE；不能宣称“最新 MCP 全兼容” |
| 任务结果 | `src/app/services/task-result.ts`、`task-result-node.ts` | workspace、changes、verification、artifacts、依赖、driver；单条、批量、wait | 应继续作为唯一结果投影，不为各 Adapter 另建结果真相 |
| 项目驱动者 | `src/app/services/task-driver.ts`、`core/task/driver.ts` | 项目级单活跃 driver；显式 claim；非活跃 driver 不派单 | **driver 是编排权，不是 CLI 进程适配器**，两个概念必须继续分开 |
| worker / reviewer | `src/app/services/eval-optimize-agent.ts`、`eval-optimize-loop.ts` | 复用 `TaskTransportFactory`；不同 characterId；独立会话；共享 deadline；严格 JSON review；真实验证优先 | 可在支持时用原生 response schema；无该能力时仍需严格解析，不能靠提示词声称协议保证 |
| 组装根 | `src/stratix-gateway/service/boot.ts` | transport、结果、driver、自循环在同一 service 组装 | 新 Adapter/OS/Secret Provider 应在这里注入，不能泄进 core 零 IO 层 |

---

## 3. OpenClaw 拆解

本机安装为 `openclaw@2026.12.1`。以下 `OC` 指：

```text
/home/hotjp/.openclaw/tools/node-v24.22.1/lib/node_modules/openclaw
```

上游源码仓库：<https://github.com/openclaw/openclaw>。

### 3.1 它如何统一接入不同 CLI / Agent

#### 第一层：Provider、Model、Runtime、Channel 不混用

| 层 | 职责 | 示例 |
|---|---|---|
| Provider | 认证、模型发现和模型引用 | `anthropic`、`openai`、`moonshot` |
| Model | 具体模型身份 | `anthropic/claude-*`、`openai/gpt-*` |
| Runtime | 真正执行 turn 的 loop / 后端 | `openclaw`、`claude-cli`、`codex`、ACP |
| Channel | 消息入口、路由与出口 | Feishu、Slack、Discord、WebChat |

模型级 `agentRuntime.id` 优先于 provider 级配置；`auto` 让已注册 harness 认领匹配路由，无人认领才回内建 runtime。**Provider/model 前缀本身不选择 harness。** 已开始执行的 turn 不应跨 runtime 重放，避免重复模型调用或工具副作用。

出处：

- `OC/docs/concepts/agent-runtimes.md`：开头分层表、`Runtime selection`、`Compatibility contract`。
- `OC/docs/agent-runtime-architecture.md`：`Runtime Layout`、`Runtime Selection`。
- `OC/docs/gateway/config-agents/runtime-and-cli-backends.md`：`Runtime policy`。

#### 第二层：四种集成形态分别建模

| 形态 | 上游拥有什么 | OpenClaw 接口 | Stratix 应如何使用 |
|---|---|---|---|
| Provider plugin | 普通模型 HTTP/WebSocket API | Provider 注册、模型目录、认证 transport | 只在 Stratix 需要直接模型推理时采用，不等于接入完整 coding Agent |
| CLI backend | 本地 CLI 执行 turn，可复用 CLI 登录 | `api.registerCliBackend(...)`、`CliBackendConfig` | 对应现有 `CliAdapter`，是一期主干 |
| Embedded harness | 完整原生 loop、线程、压缩、工具事件 | Agent Harness 注册及 runAttempt | 只在确需深度原生能力时新增，不要把所有 CLI 都嵌入 |
| ACP/acpx | 独立持久 coding session 与控制面 | `sessions_spawn({runtime:"acp"})`、`/acp`、bindings | 作为持久外部 harness 的可选 Adapter，不与一次性 CLI 混写 |

出处：`OC/docs/plugins/cli-backend-plugins.md` 的 `What the plugin owns`；`OC/docs/gateway/cli-backends.md` 开头；`OC/docs/tools/acp-agents.md` 的 `ACP versus sub-agents`、`How ACP runs Claude Code`。

几个名字相同但路径不同的实际例子：

| 名称 | OpenClaw 中的不同路径 | 选择依据 |
|---|---|---|
| Claude | 普通 managed turn：标准 `anthropic/*` 模型引用 + `agentRuntime.id:"claude-cli"`；外部持久 harness：ACP target `claude` | 前者把 Claude Code 当执行后端，后者需要 ACP 会话/绑定/控制 |
| Kimi | Moonshot/Kimi Coding API 是模型 Provider；外部 Kimi Code CLI 是 ACP target `kimi` | API 凭据、模型目录与 CLI 登录不是同一件事 |
| OpenCode | `opencode/*` 等可表示模型 Provider；外部 OpenCode CLI 是 ACP target `opencode` | 不能因字符串相同就共用认证或 session 语义 |
| Codex | 原生 Codex app-server runtime 与 OAuth；显式 ACP/acpx 时才是 ACP target `codex` | 默认 Codex 路径不应被误写成 ACP |

出处：`OC/docs/tools/acp-agents/quickstart.md` 的 `Supported harness targets`；`OC/docs/providers/moonshot.md`、`providers/opencode.md`；`OC/docs/concepts/agent-runtimes.md` 的 `Codex surfaces`。

#### 第三层：CLI 的启动和解析成为可声明契约

OpenClaw `CliBackendConfig` 的字段很值得复用：

| 类别 | 字段示例 |
|---|---|
| 启动 | `command`、`args`、`resumeArgs`、`env`、`clearEnv` |
| 输入 | `input: arg|stdin`、`maxPromptArgChars` |
| 输出 | `output: json|jsonl|text`、`jsonlDialect`、自定义 `parseJsonlEvent` |
| 会话 | `sessionArgs`、`sessionMode: always|existing|none`、`sessionIdFields` |
| 模型与 prompt | `modelArg`、`modelAliases`、`systemPromptArg/FileArg`、`systemPromptMode/When` |
| 图片 | `imageArg`、`imageMode`、`imagePathScope` |
| 可靠性 | `serialize`、`reliability.watchdog`、`freshSessionRecovery` |
| 工具与权限 | `bundleMcp`、`nativeToolMode`、`toolAvailabilityEnforcement` |
| 生命周期 | `prepareExecution`、`resolveExecutionArgs`、`ownsNativeCompaction` |

关键边界：配置选择 backend，**命令协议由受信任的 Adapter 代码拥有**；不是让用户在 JSON 里任意拼接 shell。这个原则与 Stratix 现有 `custom.ts` 的 argv 直拼和字符白名单一致。

出处：`OC/docs/plugins/cli-backend-plugins.md` 的 `Config shape`、`Advanced backend hooks`、`MCP tool bridge`。

### 3.2 OpenClaw 给 Agent 的友好接口

| 接口 | 设计与语义 | 出处 |
|---|---|---|
| MCP Client | `mcp.servers` 支持 stdio、SSE、Streamable HTTP；连接/请求超时、tool filter、OAuth；目录缓存不授予执行权 | `OC/docs/tools/mcp.md`；`OC/docs/gateway/config-extensions.md` 的 `MCP` |
| CLI loopback MCP | `bundleMcp` 将 Gateway 工具按当前 run 授权投影给 CLI；每次调用重新检查 grant、requester 与 caller liveness | `OC/docs/gateway/cli-backends.md` 的 `Bundle MCP overlays`、`How it works` |
| OpenClaw 作为 MCP Server | `openclaw mcp serve` 暴露 conversation/history/send/event/approval 工具；只复用已有 route，live queue 与 durable history 分开 | `OC/docs/cli/mcp/serve.md` |
| `sessions_spawn` | `task/taskName/label/agentId/runtime/cwd/runTimeoutSeconds/context/cleanup/sandbox` 等显式字段；返回 run/session receipt，而非完成结果 | `OC/docs/tools/subagents/tool-reference.md` |
| 完成路径 | 普通 announce + `sessions_yield`、collector + 显式 wait、fire-and-forget + inspect 三种路径分开 | 同上，`Tool: sessions_yield`；`tools/subagents/slash-command.md` |
| 上下文文件 | `AGENTS.md` 管操作规则，`SOUL.md` 管人格，`USER.md` 管稳定偏好，`MEMORY.md` 管策展长期事实；workspace 与 cwd 分离 | `OC/docs/concepts/agent-workspace.md`；`concepts/system-prompt.md` |
| 有界上下文 | 单文件默认 20,000、总量默认 60,000 字符；subagent 默认只注入 AGENTS；稳定前缀与每轮动态事实分开 | `OC/docs/gateway/config-agents/workspace-and-bootstrap.md`；`concepts/system-prompt.md` |
| Skills | `SKILL.md`；发现优先级、requires bins/env/config/os、agent allowlist、按需正文、session revision 快照 | `OC/docs/tools/skills.md` 的 `Loading order`、`Gating`、`Snapshots and refresh` |
| 工具白名单 | 插件加载、Skill 可见、模型工具目录、实际执行/沙箱是四层；deny 优先，后层只能收窄 | `OC/docs/gateway/security/tool-permissions.md`；`tools/multi-agent-sandbox-tools.md` |
| Channel | core 保留共享 message、session 和路由；插件拥有账号、平台 grammar、能力和最终 transport | `OC/docs/plugins/sdk-channel-plugins.md`；`channels/channel-routing.md` |
| SecretRef | `{source: env|file|exec|store, provider, id}`；解析有超时/大小/权限约束，配置存引用而非秘密 | `OC/docs/gateway/secrets/secretref-contract.md` |

两个容易忽略的安全事实：

- Skill 出现在 prompt 中，不代表它获得 shell 或文件权限。
- MCP tool catalog、session id、缓存 schema 都不是授权；真正的授权在当前 run、文件系统、沙箱和凭据边界。

### 3.3 哪些设计值得 Stratix 直接借鉴

| 优先级 | 借鉴项 | 落到 Stratix 的动作 | 依据 |
|---|---|---|---|
| P0 | 四层模型 | `agentKind` 不再同时暗示安装、账号、模型和协议；Manifest 分开记录 | `concepts/agent-runtimes.md` |
| P0 | 显式 run receipt | 增加 `runId/sessionId/accepted/resolvedAdapter/resolvedVersion`；accepted 与 done 分开 | `tools/subagents/tool-reference.md` |
| P0 | attempt-scoped authority | 每次 MCP/权限调用绑定 run、角色、项目和当前 grant；不得复用上一 turn 权限 | `gateway/cli-backends.md` |
| P0 | 不在副作用后换 runtime 重放 | 只有确认尚未开始执行才可重试；未知状态查原 runId | `concepts/agent-runtimes.md` |
| P0 | 统一工具策略后投影 | 一份 Stratix 工具策略，投影为 MCP filter、CLI argv、ACP permission | `tools/multi-agent-sandbox-tools.md` |
| P1 | CLI 声明式 dialect | 保留现有纯 Adapter，补 stdin、response schema、图片、watchdog 等 capability | `plugins/cli-backend-plugins.md` |
| P1 | 小目录 + 按需 Skills | 只把 name/description/location 入上下文；记录 revision；可见性不等于授权 | `tools/skills.md` |
| P1 | 稳定/动态上下文分载体 | persona 与项目 AGENTS 稳定；活跃任务、时间、预算按轮注入 | `concepts/system-prompt.md` |
| P1 | SecretRef SPI | 支持 env/file/exec/store；exec 不经 shell、限制输出与环境，解析后原子替换快照 | `gateway/secrets/secretref-contract.md` |
| P1 | Channel 只负责 transport | 若 Stratix 增加外部通知，不让 Feishu/Slack 各写一套派单协议 | `channels/channel-routing.md` |
| P2 | 原生会话 mirror | 保存 opaque external session ref，同时把可展示事件镜像到 Stratix 会话 | `plugins/sdk-agent-harness/sessions-and-results.md` |

**不应原样复制：** 默认跨 session 可见性过宽、外部 ACP 与宿主 sandbox 边界不一致、完整环境变量继承，以及“native 工具出现 hook 就等于经过完整审批”的假设。Stratix 默认应更窄。

---

## 4. 主流 Agent 可编程调用对照

### 4.1 本机真实安装核验

```text
claude  -> 2.1.336 (Claude Code)
codex   -> codex-cli 0.174.0
opencode-> opencode v2.4.4
kimi    -> 2.8.1
gemini  -> 未找到
aider   -> 未找到
```

路径事实：

- `claude`、`codex` 的 command-wrapper 与 `opencode` shim 都指向 `/usr/bin/mise`，再由 mise 分派到实际版本。
- 当前 PATH 的 `kimi` 是 `/usr/bin/kimi`，属于 `kimi-code 2.8.1-1`，帮助明确为 Kimi Code CLI；mise 里另有 2.9.0，但不是当前 PATH 首选。
- `/usr/bin/claude` 另有 2.1.334，也不是当前 PATH 首选。**探测报告必须保存实际调用路径和版本，不能只保存一个 kind。**
- 执行 wrapper 时应保留原 wrapper 路径；不能因 `readlink -f` 得到 `/usr/bin/mise` 就直接把 binary 改成 mise。

### 4.2 能力矩阵

> “结构化输出”分为机器可读事件与最终答案 schema，两者不是一回事。已装项的命令/帮助已实测；没有发起模型任务。Gemini、Aider 为官方文档对照，**本机未验证**。

| Agent | 非交互调用 / 续接 | 结构化输出 | MCP Client / Server | 凭据方式 | 推荐接入点 |
|---|---|---|---|---|---|
| **Claude Code** | `claude -p "..."`；`--continue` / `--resume` | `--output-format text|json|stream-json`；`--json-schema` 约束最终结果 | Client：stdio/HTTP/SSE 等；Server：`claude mcp serve` | 原 CLI 登录、API key/OAuth token、apiKeyHelper、云厂商认证 | **P0**：stream-json Adapter；按次 `--mcp-config` / 严格配置；稳定结果用 JSON Schema |
| **Codex CLI** | `codex exec "..."`；`codex exec resume <id>` | `codex exec --json` JSONL；`--output-schema`；`-o` 保存最终消息 | Client：stdio/Streamable HTTP；**本机 0.174.0 未确认 MCP Server**；app-server 不等于 MCP | ChatGPT 登录、`CODEX_API_KEY` / 官方 login 流程 | **P0**：`exec --json` + response schema + sandbox/approval 参数；app-server 后置 |
| **Kimi Code CLI** | `kimi -p "..."`；`-c` / `-S <id>` | `--output-format text|stream-json`；未见最终答案 JSON Schema | Client：stdio/HTTP/SSE、OAuth；未确认 MCP Server；`kimi acp` 是 ACP 而非 MCP | `kimi login` device-code、平台 API key、多 provider 配置 | **P1**：将现有 text Adapter 升级为 stream-json；持久控制再评估 ACP |
| **OpenCode** | `opencode run "..."`；`--continue` / `--session` / `--fork` | `opencode run --format json` NDJSON；未见最终答案 JSON Schema | Client：本地/远程 MCP、OAuth；未确认 MCP Server；`acp` 和 `serve` 不是 MCP Server | `opencode auth login`、provider 环境/命令 | **P1**：简单任务用 run；长期服务用 serve API；ACP 可选，固定事件 schema 版本 |
| **Gemini CLI**（未装） | 官方文档：`gemini -p "..."`；`-r latest|<id>` | 文档：text/json/stream-json；未见最终答案 JSON Schema | Client：stdio/SSE/Streamable HTTP；未确认 MCP Server；实验 ACP | Google OAuth、`GEMINI_API_KEY`、Vertex/ADC | **P1 安装后**：先采真实 stream-json 样例再写 Adapter，不直接照抄其他 Gemini 系 fork |
| **Aider**（未装） | 官方文档：`aider --message "..." [files...]` / `--message-file` | 未找到稳定 JSON 事件或最终 response schema | 未确认原生 MCP Client/Server | 各模型 provider API key、`.env`、YAML/CLI 参数 | **P2**：文本/补丁型 generic Adapter；不作为统一 MCP、权限或流式能力基线 |

### 4.3 接入时的具体注意事项

1. **Kimi 不应继续只按纯文本处理。** 本机 2.8.1 帮助已有 stream-json；升级 Adapter 前保存真实 stdout/stderr 样例，并验证 `session.resume_hint`。官方文档还说明 shell 中的 `KIMI_API_KEY` 等变量不一定被自动读取，需按其 provider 配置显式指定 `api_key` / `api_key_env`，不能假设 `export` 就够。
2. **Claude / Codex 的 response schema 是能力，不是公共事件格式。** 上层可统一 `responseSchema` 选项；不支持的 Adapter 返回 `capability_unsupported` 或选择严格后验校验，不能假装上游保证。
3. **OpenCode 有三种不同接口。** `run --format json`、`serve` HTTP API、`acp` 分别适合一次性、服务式和编辑器式控制；不得把三者写成“MCP Server”。
4. **非交互不等于只读。** 自动权限、写文件、shell、自动 commit 都可能在 headless 下发生。Stratix 默认应采用最小权限、受控 cwd、沙箱和输出预算；不要默认复制 `--yolo`、`--dangerously-*`、Aider 自动确认/提交。
5. **MCP 配置按 run 注入。** 优先使用临时配置、独立配置根或项目级配置；未经授权不要改用户全局 MCP 配置，也不要让不同任务共享过宽授权。
6. **凭据不进 argv、prompt、事件和日志。** 原 CLI 登录优先由 CLI 自己读取；Stratix 自有 secret 通过受控 env/文件描述符/Secret Provider 注入。

官方资料：

- Claude Code：[Headless](https://code.claude.com/docs/en/headless)、[MCP](https://code.claude.com/docs/en/mcp)、[Authentication](https://code.claude.com/docs/en/authentication)
- Kimi Code：[命令参考](https://moonshotai.github.io/kimi-code/zh/reference/kimi-command.html)、[MCP](https://moonshotai.github.io/kimi-code/zh/customization/mcp.html)、[ACP](https://moonshotai.github.io/kimi-code/zh/reference/kimi-acp.html)
- OpenCode：[CLI](https://opencode.ai/docs/cli/commands)、[MCP](https://opencode.ai/docs/mcp-servers)、[Server](https://opencode.ai/docs/cli/web)、[ACP](https://opencode.ai/docs/cli/acp)
- Codex：[非交互](https://developers.openai.com/codex/noninteractive)、[MCP](https://developers.openai.com/codex/mcp)、[认证](https://developers.openai.com/codex/auth)、[CLI reference](https://developers.openai.com/codex/cli/reference)
- Gemini CLI：[Headless](https://geminicli.com/docs/cli/headless/)、[MCP](https://geminicli.com/docs/tools/mcp-server/)、[认证](https://geminicli.com/docs/get-started/authentication/)
- Aider：[Scripting](https://aider.chat/docs/scripting.html)、[API keys](https://aider.chat/docs/config/api-keys.html)、[Options](https://aider.chat/docs/config/options.html)

---

## 5. 通用协议与 SDK 的边界

### 5.1 一张表看清定位

| 技术 | 解决什么 | 不解决什么 | Stratix 决策 |
|---|---|---|---|
| **MCP** | Agent 发现/调用工具、读取资源、使用 prompt；Host 管权限和组合 | 不天然定义通用 Agent 的持久会话、worker 生命周期或跨组织任务协作 | **P0 主干**：保留 Stratix MCP Server；需要消费外部工具时补 MCP Client；声明实际版本与能力 |
| **ACP** | Client 与 coding Agent 的会话、prompt、工具、权限、取消等交互 | 不是模型 API，也不是跨组织 Agent 发现协议 | **P2 可选**：持久外部 harness 使用；一次性任务继续用 CLI |
| **A2A** | 独立、通常不透明的 Agent 服务之间的 Message/Task/Artifact、发现、取消、流式与异步协作 | 不是本地函数调用或工具协议；不减少认证、网络和多租户工作 | **不进首版骨干**；有外部需求再做 Client，Server 更后 |
| **OpenAI Agents SDK** | 在进程内构建 OpenAI Agent loop、tools、handoffs、sessions、guardrails、tracing | 不是任意 CLI 的中立适配协议 | 只有内嵌 OpenAI runtime 的真实需求才新增 SDK Adapter |
| **Claude Agent SDK** | 嵌入 Claude Code loop、工具、hooks、MCP、permissions、sessions | 不是中立协议，也不替代二进制、认证和权限管理 | P2 深度 Claude 集成选项；一期继续复用 CLI |
| **Google ADK** | 构建/运行/评估/部署 Agent，支持工作流、本地 subagent、MCP 和可选 A2A | 使用 ADK 不自动获得 A2A，也不适配其他厂商 CLI | 只有托管 ADK Agent 或 Google 生态需求才接入 |

ACP 资料：<https://agentclientprotocol.com/>；OpenClaw 的实际外部 harness 用法见 `OC/docs/tools/acp-agents.md`。

SDK 资料：

- [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/)、[Orchestration](https://openai.github.io/openai-agents-python/multi_agent/)
- [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)、[Subagents](https://code.claude.com/docs/en/agent-sdk/subagents)
- [Google ADK](https://adk.dev/get-started/about/)、[ADK A2A](https://adk.dev/a2a/)

Claude Agent SDK 的官方文档还另有第三方产品认证约束；不能把“本机复用 CLI 登录”自动推断为“可将订阅嵌入第三方多租户产品”。涉及对外服务时应单独核对条款。

### 5.2 MCP 的版本与传输必须写准确

MCP 是 Host–Client–Server 架构，Server 可提供 Tools、Resources、Prompts；stdio 适合本地子进程，Streamable HTTP 适合独立服务。不同规范版本的 session、反向请求、sampling/roots/elicitation 等差异很大，不能只写一句“支持 MCP”。

Stratix 当前实现证据：

- `src/stratix-gateway/mcp/server.ts`：`MCP_PROTOCOL_VERSION = '2024-11-05'`，方法是 initialize / ping / tools/list / tools/call。
- `src/stratix-gateway/mcp/transport/http.ts`：POST `/mcp`，返回 JSON；GET/SSE 未实现。
- `src/stratix-gateway/mcp/envelope.ts`：业务失败用 `isError + {ok:false,error}`，协议错误走 JSON-RPC error。

建议公开一张实际能力表：协议版本、stdio/HTTP、是否支持旧 SSE、tools/resources/prompts、通知、取消和认证。升级协议时另做兼容性测试，不能静默改握手版本。

官方规范（访问日期 2026-12-04）：[Architecture](https://modelcontextprotocol.io/specification/2026-07-28/architecture/)、[Transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/)、[Versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning/)。

### 5.3 Stratix 该不该支持 A2A

**结论：不把 A2A 放进首版；P2 按真实外部集成需求实现 Client，P3 才考虑 Server。**

理由：

1. 本机 Claude/Kimi/OpenCode/Codex 子进程共享 Stratix 的任务、文件系统和审计，CLI/MCP/ACP 已更直接。
2. 给每个本地 CLI 包 A2A Server，只会增加 Agent Card、远程 Task、认证、流式、回调和状态映射，不增加实际兼容性。
3. A2A 的真正价值是接外部独立 Agent 服务：不同团队、语言、框架，且双方不需要公开内部记忆、推理和工具。
4. A2A Task、Stratix Task、MCP Tasks 扩展不是同一对象，必须显式映射 id、状态、Artifact、取消和幂等。
5. 当前 A2A 已是 Linux Foundation 下 AAIF 的托管项目，规范有 JSON-RPC、gRPC、HTTP+JSON/REST 等绑定；不能实现一个旧 JSON-RPC 形态就宣称完整兼容。

若触发 P2，Client 最小闭环为：校验 Agent Card → 按 supportedInterfaces 选绑定 → send/query/cancel → 流式更新 → Artifact 映射 → 认证/超时/幂等。Server 只有在“外部系统需要调用 Stratix 管理的 Agent”时才做。

来源：[Google 发布公告](https://developers.googleblog.com/en/a2a-a-new-era-of-agent-interoperability/)、[AAIF](https://aaif.io/projects/)、[A2A Specification](https://a2a-protocol.org/latest/specification/)、[A2A 与本地 sub-agent 的选择](https://adk.dev/a2a/intro/)。

---

## 6. 操作系统层（Omarchy）

### 6.1 实测命令与输出

本机为 Omarchy 4.5.0（Arch 系），包版本 `4.5.0-3`。正确版本命令是 `omarchy version`；`omarchy --version` 不是有效命令。

```text
$ pacman -Q omarchy
omarchy 4.5.0-3

$ omarchy agent --help
Usage:
  omarchy agent [--inline] [--pick]
Launch the default coding agent in a terminal
...
omarchy agent account add   ... Sign in to a Claude, Codex, or Grok subscription
omarchy agent account list  ... List Claude, Codex, and Grok subscription accounts and their limits
omarchy agent account mode  ... Switch ... accounts automatically near a limit, or only notify
omarchy agent account use   ... Choose which ... account new sessions use
omarchy agent prompt        ... Launch the default coding agent with a prompt
omarchy agent usage update  ... Regenerate the AI agent usage data files
```

`omarchy commands --all --json` 实测返回 `{ok, commands}`；本次统计共 561 项，`group=="agent"` 38 项，其中 11 项公开、27 项 hidden。Agent 组项均标 `requires_sudo:false`。

可复现的过滤与关键输出为：

```text
$ omarchy commands --all --json | jq -r '.commands[] | select(.group=="agent") | [.route,.hidden] | @tsv'
omarchy agent account add       false
omarchy agent account list      false
omarchy agent account use       false
omarchy agent account exec      true
omarchy agent account home      true
omarchy agent account state     true
omarchy agent account transfer  true
...
```

这里同时证明了两个事实：账号列表/选用有公开入口；按账号执行、配置 home、registry 和凭据传输则被上游明确标为 hidden。

公开相关入口还包括：

```text
omarchy default agent [pi|omp|opencode|ori|claude|codex|grok|openclaw|...|kimi|qwen|dsh|...]
omarchy mise install <package> [command-name [bin-name]]
omarchy update mise
omarchy install ai openclaw
omarchy install openclaw cli
```

`mise ls --current` 实测能看到 claude 2.1.336、codex 0.174.0、opencode 2.4.4、Kimi Code 2.9.0 等声明；其中不少项标为 `lazy`，**声明可用不等于当前已安装或已验证**。

### 6.2 Omarchy 如何统一管理 Agent、安装和订阅账号

本机文件依据：`/usr/bin/omarchy-agent`、`/usr/bin/omarchy-default-agent`、`/usr/bin/omarchy-agent-prompt`、`/usr/bin/omarchy-agent-account-*`、`/etc/mise/conf.d/omarchy-tools.toml`、`/usr/share/omarchy/shell/plugins/agents/README.md`。

- **默认 Agent**：选择写入 `~/.config/omarchy/defaults/agent`；默认经 TUI 终端启动，`--inline` 才直接执行。
- **安装**：多数 CLI 通过 mise 懒安装/更新；OpenClaw、Hermes 有专门安装器。默认声明偏 `latest` 和自动更新，不等于可重复部署。
- **多订阅账号**：公开账号管理只覆盖 Claude、Codex、Grok；支持 add/list/use/mode/copy/remove/rename。自动切换只影响新会话，运行中会话保持账号 pin。
- **隔离模型**：主账号沿用 `~/.claude`、`~/.codex`、`~/.grok`；附加账号 state 位于 XDG state 下。registry 存显示安全元数据，不存 token；账号目录分离登录，历史/技能/设置可共享。这不是完整租户沙箱。
- **启动安全**：源码显示启动器会给部分 Agent 加自动批准/绕过提示参数，如 Claude 的 permission auto、Codex 的 approve-for-me、Grok 的 bypassPermissions。故不能将 `omarchy agent --inline` 直接当无人值守安全执行接口。

本次未实际安装、登录、切换账号或运行 usage collector；上述运行行为为帮助与源码静态核验，标注为**未做端到端验证**。

### 6.3 Stratix 如何借力，而不是再管一份

**明确建议：安装与账号以复用为主；Stratix 只自建跨平台接口和元数据，不自建平行凭据库。**

| 事项 | Omarchy 上 | 非 Omarchy | 不应做 |
|---|---|---|---|
| 发现 | PATH 探测 + `omarchy version` + 公开 commands JSON + mise 实际版本 | PATH、系统包、官方安装器 | 把 lazy 声明当成已安装 |
| 安装 | 用户明确要求时调用公开安装/default agent 流程，或打开对应终端命令 | 使用官方/系统包/可选 mise 后端 | 在任务执行中静默安装、升级或切换默认 Agent |
| 登录 | 复用原 CLI / 公开 `omarchy agent account ...` 流程 | 原 CLI 官方 login | 读取、复制、再保存 token |
| 账号显示 | 经用户许可读取公开 list 的安全元数据 | 只显示原 CLI 的单账号/未知状态 | 直写 Omarchy registry 或宣称所有 Agent 都支持多账号 |
| 每次执行 | 仍走 Stratix 受控 CLI/ACP Adapter | 同一 Adapter 抽象 | 依赖 hidden `account exec/home/state/transfer` 作为稳定契约 |
| 更新 | 记录实际版本与 Adapter 兼容状态 | 同样固定/记录版本 | 因 Omarchy 自动更新而静默改变生产事件解析 |

特别边界：隐藏的 `omarchy agent account exec` 虽然帮助写着“Run ... as the selected subscription account”，但它在 commands JSON 中明确 `hidden=true`。在 Omarchy 提供公开、版本化的 per-account headless 契约之前，Stratix 不应把它做成硬依赖，也不应通过反复全局 `account use` 来模拟并发账号隔离。

### 6.4 OS 级机制的依赖定位

| 机制 | 本机实测 | Stratix 定位 |
|---|---|---|
| **mise** | `/usr/bin/mise`，2026.11.16；多个 Agent wrapper/shim 由它分派 | 可选安装/运行后端；保存 wrapper 原路径和解析版本，不作为跨平台硬依赖 |
| **systemd --user** | `systemctl --user is-system-running` 返回 running；systemd 262 | Linux 可选 service 后端，适合常驻 gateway；核心不能假设 user bus、linger 或图形会话存在 |
| **polkit / pkexec** | pkexec/polkit 128；Omarchy 有 Quickshell 图形 polkit agent | 仅用于用户明确请求的系统级安装/修复；普通 Agent、用户目录安装和派单不提权 |
| **libsecret / secret-tool** | secret-tool 与 Secret Service 存在 | Stratix 自有 secret 的可选 Linux Provider；不得借此读取 Agent 私有登录来代替官方流程；无服务时不静默落明文 |
| **XDG** | config/data/state/cache 变量当前未设置，runtime dir 已设置 | 使用标准默认路径与 env override；状态、缓存、配置分开，跨平台仍需路径抽象 |
| **grim / omasnap** | grim 1.5.0；Omarchy screenshot 当前转 omasnap | 可选 Wayland 证据/截屏增强；需真实图形会话与授权，不进入 Agent 核心依赖 |

最终判断：**Stratix 应拥有跨平台 Adapter SPI，但不应拥有另一套 Omarchy 专用安装器和订阅 token 仓库。** 在 Omarchy 上提供原生复用体验，离开时降级到官方 CLI 和单账号，不伪造同等能力。

---

## 7. 建议的统一 Agent Adapter 抽象

### 7.1 设计原则

1. **扩展现有两层，而非替换。** 下层继续是 `CliAdapter`（拼参数/解析）与 runtime（进程）；新增上层 `AgentAdapter` 统一 probe、run、session、权限和结果。
2. **能力显式，未知就是未知。** 不用一个 `AgentKind` 推断所有能力；每个版本独立报告 streaming、resume、schema、MCP、permission 等。
3. **内部 id 与外部 id 分离。** Stratix 的 `runId/sessionId/taskId` 稳定；厂商 session/thread id 作为 opaque ref 保存。
4. **driver 与 executor 分离。** driver 决定“谁有权编排”；Adapter 决定“哪个进程/runtime 执行”；character 决定“谁承接任务”。
5. **结果是投影，事件有顺序。** 任务结果仍由 core/SQLite/worktree/审计投影；Adapter 事件带 runId + seq，不自行造第二份任务状态。

### 7.2 Manifest 与探测

```ts
type Support = 'yes' | 'no' | 'unknown';

interface AgentManifest {
  schemaVersion: 1;
  adapterId: string;                 // claude-cli / kimi-cli / opencode-http / acp-acpx
  kind: 'cli' | 'acp' | 'sdk' | 'a2a';
  displayName: string;
  source: 'path' | 'omarchy' | 'mise' | 'manual' | 'plugin';
  launch: { binary: string; resolvedPath?: string }; // 不含 secret
  version: string | null;
  protocol: { name: string; version: string | null };
  capabilities: {
    streaming: Support;
    structuredEvents: Support;
    responseSchema: Support;
    resume: Support;
    toolEvents: Support;
    mcpClient: Support;
    permissionRelay: Support;
    cancellation: Support;
    persistentSession: Support;
    images: Support;
  };
  auth: {
    mode: 'native-cli' | 'secret-ref' | 'external' | 'none' | 'unknown';
    status: 'ready' | 'required' | 'failed' | 'unknown';
    accountLabel?: string;           // 仅显示安全元数据
    secretRef?: SecretRef;            // 永不放 secret 值
  };
  probedAt: string;
  diagnostics: { code: string; message: string }[]; // 有界、脱敏
}
```

`probe()` 只回答安装、版本、协议和可观察认证状态；不能通过一次真实收费模型调用来“探测”。认证 ready 也不代表每次执行一定成功。

### 7.3 Run 接口与回执

```ts
interface AgentRunRequest {
  taskId: string;
  runId: string;                     // Stratix 生成；重试沿用关联关系
  characterId: string;
  driver: string;                    // 编排来源，不是 Adapter id
  prompt: string;
  cwd: string;
  externalSessionRef?: { adapterId: string; value: string };
  responseSchema?: Record<string, unknown>;
  context: { mode: 'isolated' | 'fork'; refs: string[] };
  policy: {
    toolAllow: string[];
    permissionMode: 'deny' | 'ask' | 'scoped-allow';
    sandbox: 'inherit' | 'require' | 'off';
  };
  budget: { timeoutMs: number; idleTimeoutMs?: number; maxOutputEvents?: number };
  idempotencyKey?: string;
}

interface AgentRunHandle {
  receipt: {
    status: 'accepted';
    taskId: string;
    runId: string;
    sessionId: string;
    adapterId: string;
    resolvedVersion: string | null;
    initialTaskStatus: 'sent' | 'not-sent' | 'unknown';
  };
  events: AsyncIterable<AgentEvent>;
  result: Promise<AgentRunResult>;
  cancel(reason?: string): Promise<void>;
  steer?(text: string): Promise<void>;
  dispose(): Promise<void>;
}
```

`accepted` 只表示受理。`result` resolve 才表示执行 settled；结果是否被父 Agent 消费、是否投递到外部 channel，另记审计事实。

### 7.4 公共事件与结果

```ts
interface AgentEvent<T = unknown> {
  v: 1;
  runId: string;
  seq: number;
  at: string;
  type: 'message' | 'tool_use' | 'tool_result' | 'session' |
        'usage' | 'permission_required' | 'warning' | 'done' | 'error';
  payload: T;                       // 公共词汇；原始事件另有界归档
}

interface AgentRunResult {
  runId: string;
  status: 'completed' | 'failed' | 'cancelled';
  summary: string;
  externalSessionRef?: { adapterId: string; value: string };
  structured?: unknown;             // 仅在实际 schema 校验成功后出现
  usage: { outputEvents: number; inputTokens?: number; outputTokens?: number; costUnits?: number };
  error?: AgentError;
  artifacts: { kind: string; path: string }[];
}
```

- `usage.costUnits` 只接受真实计量；无法获得时缺省，不用 token 猜费用。
- tool event 只说明“观察到某工具活动”，不证明 Stratix 已审批或执行。
- 长输出仍进既有任务全文/审计文件；`TaskResultEnvelope` 继续提供 workspace、changes、verification、artifacts、evaluation、driver 和依赖视图。
- reviewer 的 `decision` 是证据之一；真实 diff 与验证退出码仍是放行依据。

### 7.5 生命周期

```text
detected -> ready | auth_required | unavailable
ready -> accepted -> preparing -> running
running -> awaiting_permission -> running       （可选）
running -> completed | failed | cancelled
任意执行态 -> cancelling -> cancelled/failed
终态 -> cleanup -> retained | disposed
```

必须区分：

- **父任务结束**不自动意味着已接受的 detached child 结束。
- **Gateway 重启**后，内存 running 不自动复活；按原 runId 查外部状态和本地结果，标记 interrupted/unknown，而非重复 spawn。
- **dispose** 只释放进程/连接；worktree、结果和审计是否保留由独立 cleanup 策略决定。

### 7.6 错误、超时与重试

```ts
interface AgentError {
  code: 'agent_not_found' | 'adapter_unavailable' | 'capability_unsupported' |
        'auth_required' | 'auth_failed' | 'permission_denied' |
        'spawn_failed' | 'aborted' | 'timeout' | 'idle_timeout' |
        'output_budget_exceeded' | 'nonzero_exit' | 'cli_error' |
        'protocol_error' | 'rate_limited' | 'internal_error';
  phase: 'probe' | 'prepare' | 'launch' | 'running' | 'settling' | 'cleanup';
  message: string;                  // 脱敏，不含堆栈/secret
  retryable: boolean;
  hint?: string;
  detailsRef?: string;              // 有界原始日志位置
}
```

- 总 deadline、无输出 idle timeout、输出事件预算是三条正交限制；reviewer/verification 继承同一剩余 deadline。
- 取消/超时必须终止整个进程树；建议 SIGTERM 后有限 grace，再升级强杀，并等待资源清理完成。
- `retryable=true` 只允许调用方在同一安全边界内决策，**不代表可自动重放**。一旦模型或工具可能已产生副作用，不跨 Adapter 自动重试。
- 同一 `idempotencyKey` 重放返回首次 task/run；受理结果未知时查原 request/run，不能新建一单碰运气。
- 限流、认证失败、协议错误、用户取消应分型；不要全压成 `nonzero_exit`。

---

## 8. 分期路线与代码映射

### P0：把现状做成可验证的兼容基线

1. - [x] 在 `agent-detector.ts` 记录实际 launch path、安装来源、版本、auth status 和 probe diagnostics；Omarchy/mise 只是 source。
   **进展（task_1797444860067_17 核验）**：已由 task_1797400632662_18 落地 —— `AgentProbeRecord`
   （launchPath / installSource / version / auth / stages / diagnostics）、`classifyInstallSource`
   （omarchy / mise / system-path / npm-global / npx-runner / other）、`agent-detector-auth.ts`
   （只记可观察面的认证观测）、`agent-detector-record.ts`（落盘）；本任务补**守卫测试**
   `src/app/__tests__/cli-transport-compat-contract-p0.test.ts`（四样事实逐项落位 + 密钥值不进
   record / serialize / persist 输出）。
   **进展（task_1797894913622_12 核验）**：本条从「探测器算得出」推进到「**生产消费面真的看得见**」——
   ① **auth 与 stages 进生产消费面**：service 侧探测接线
   （`src/stratix-gateway/service/agent-detection.ts`）订阅**记录面**
   （`DetectAllAgentsOptions.onRecord`，此前零生产调用方）⇒ 逐条落盘到
   `<dataDir>/agent-probes/<kind>.json`（`agent-detector-record.ts` 的落盘器**首次有了生产调用方**），
   auth 观测与逐阶段耗时 / 降级路径在生产上可见；
   ② **Manifest 的 auth 面观测化**（`manifest.ts` 新增 `withAuthObservation`）：按五值证据状态词表映射 ——
   `indicator-present ⇒ verified`（只实测「指示面在位」，存在 ≠ 凭据有效 ≠ 已登录）、
   `indicator-absent / no-indicator ⇒ unknown`（证据不足，不冒充 unsupported）、
   `not-installed ⇒ unsupported`（与 launchPath 同口径）；**未观测到 ⇒ 保持 unknown**，
   静态 `blocked`（minimax）不被观测覆盖（只补 note）；
   ③ **零回退**：既有三字段读回面（`onReadback` / `withProbeFacts`）逐字节不变 —— 认证观测走**另一条面**，
   既有调用方一个字没改；
   ④ **口径更正**：旧注释「现有探测器不执行认证探测 ⇒ auth 恒 unknown」与代码事实矛盾
   （探测器确实观测，只查存在性；当时缺的是**投影层丢字段**），已在 `manifest.ts` 更正。
   守卫：`src/app/__tests__/cli-transport-compat-contract-p0.test.ts`（auth 观测映射 / blocked 不被覆盖 /
   三字段面零回退 / 落盘 auth 段只有名与状态、密钥值被涂掉）。
2. - [x] 保留 `CliAdapter`，为**内置七家**补 manifest/capability（aider 与 `custom:<id>` 走附录口径，见下「具名排除」）；用固定版本 JSONL/stderr fixtures 做契约测试。
   **进展（task_1797444860067_17 核验）**：七家 manifest（`manifest.ts` 静态证据表）与能力声明
   （`capability-registry.ts`）已由 task_1797400632662_18 落地；本任务补齐**每家 ≥1 的
   fixture 驱动契约测试**（claude/kimi/dsh 用既有真机归档；codex/opencode/openclaw/minimax 用
   `adapters/__fixtures__/task-1797444860067_17/` 样例，出处见该目录 README）+ registry ↔
   manifest 流式等级一致性守卫 + transport 全链抽查（假工厂，不真拉进程）。
   **进展（task_1797897779014_23 核验 · S2 守卫加宽）**：
   - **守卫从 2 项加宽到逐能力维度**：旧守卫只比「key 集合 + streaming」，中间五六个维度没人管。
     现按四个维度**双向**钉死（正向 registry ⇒ manifest、反向 manifest ⇒ registry，反向矩阵
     另立一份，不是正向的转置）：① `streaming` ↔ `capabilities.machineEvents`（同一件事：stdout 有没有
     机器事件流；并带 `drivability=verified ⇒ 必有机器事件证据` 的连带断言）；② `schema` ↔
     `capabilities.finalStructuredOutput`（不同件但有蕴含：接了 schema 旗标 ⇒ 终局输出必有据）；
     ③ `resume` ↔ `capabilities.session`（同一件事：会话 id 能否拿到并续接）；
     ④ `binary`（执行体）↔ `installSource`（来源分类，npx ⇔ npx-runner、mise ⇔ mise）。
     外加「registry 声明的家 ⊆ manifest 投影的家」四个维度的集合包含断言。
   - **aider 显式化**：进 `capability-registry.ts` 的**具名排除名单**
     （`ADAPTER_CAPABILITY_EXCLUSIONS`，含排除理由 + 它自己的能力声明）；守卫按「adapters 目录下
     每个导出 `*_ADAPTER_CAPABILITY` 的文件」做**穷举扫描** —— 谁有声明谁就必须被登记
     （七家注册表 ∪ 排除名单），漏登记即红。排除理由落成机器可读事实（aider `schema=unsupported`、
     `resume=none` ⇒ 无 schema/resume 探测面）。
   - **fixture 真实性标注**：每个 fixture 目录一份 README 清单，逐文件标 `real-machine`（本机真机
     原始输出，一字未改）|`synthesized`（本仓自造的合成样例 / 探针脚本）；守卫断言「目录里每个文件
     都在清单里且标签合法、清单里不许有幽灵文件」，并且**能力声明与 manifest 的证据列不许引用
     `synthesized` 样例**（合成样例只能进契约测试重放，不许充当实测证据）。
   - **同单修齐的暴露漂移**：opencode 的 `machineEvents`/`finalStructuredOutput` 与 dsh 的
     `machineEvents` 投影面原写「仓内无固定真实 fixture」，而能力声明早就在引用 2.6.4 / task-219 的
     真机样例 ⇒ 声明与投影不同步；本单按真机样例补进证据列并更正文案（**维持 documented 不升
     verified** —— 真机样例只到信封层，成功回合仍无真机样例）。
3. - [x] 升级 Kimi stream-json；Claude/Codex 接 response schema；不支持 schema 的 reviewer 继续严格 JSON 校验。
   **进展（task_1797456457006_1 核验）**：Claude/Codex 已接线 —— `SpawnOptions.responseSchema`
   （内联对象，claude ⇒ `--json-schema <JSON串>`）与 `SpawnOptions.responseSchemaPath`
   （文件路径孪生，codex ⇒ `--output-schema <FILE>`，调用方落盘、adapter 零 IO）装配进
   `buildArgs`（opt-in：没给 ⇒ argv 与接线前逐字相同）；`CliAdapter.responseSchemaSupport`
   （flag + form）作为接线声明，`capability-registry` 的 `schemaWired` 反推改「探针旗标 **或**
   接线声明」单一来源，`verifyAdapterCapabilityConsistency` 零改动；runtime 在 prepare 之前加
   **能力门禁**：未接线 adapter（kimi/opencode/openclaw/dsh/minimax + custom）被要求 schema ⇒
   `error{code:'cli_error', adapterCapability:'capability_unsupported', phase:'prepare'}`，
   无 accepted、工厂不调用、**不产出伪造 structured 结果**。**口径分叉（相对 R1 重做）**：
   能力错配语义不往 `TransportErrorCode` 词表加成员（其消费面跨层镜像 —— chat-service 的
   穷举 ERROR_LABELS、task-engine 的 TaskTransportErrorCode 镜像词表与词表钉死断言，
   本轮均为禁写文件；加成员会编译期传导），改由 error 事件的**独立可选字段**
   `adapterCapability`（词表常量 `ADAPTER_CAPABILITY_UNSUPPORTED_CODE`，transport.ts 导出）
   结构化承载，既有词表逐字不动。kimi stream-json 解析合同不动（既有 fixture 重放钉子零回归），
   全链结构化事实（message → session → done）由守卫测试钉住；不支持 schema 的 reviewer
   继续严格 JSON 校验（`parseEvalOptimizeReviewOutput` 放水路径钉死，本刀未改其实现）。
   守卫测试 `src/app/__tests__/cli-transport-response-schema-p0.test.ts`（11 例）。声明等级为
   「装配有单测证实、无真实运行样例」—— claude/codex 的 manifest `finalStructuredOutput`
   note 同步此口径，不升 verified。
   **进展（task_1797914438765_3 + task_1797916649390_17 核验 · S3：接生产调用方 + 真机样例）**：
   ① **生产路径第一次真传 schema** —— reviewer（`src/app/services/eval-optimize-agent.ts`）在
   **schema 面**上真传 `SpawnOptions.responseSchema`（此前零生产调用方传过）；**实现者与
   strict-json 面的调用方逐字不变**（那个键不存在 ⇒ argv 与接线前逐字相同）。
   ② **reviewer 口径写死成二选一（不许两可）** —— 判据只有一个：绑定的 adapter 声明了
   **inline-schema** 能力 ⇒ schema 面；否则 ⇒ 严格 JSON 校验面（`resolveEvalOptimizeReviewSchemaMode`，
   adapter 声明是唯一真相源，不是手写白名单）。逐 kind 落定：**claude-code ⇒ schema 面**；
   **codex / kimi / opencode / openclaw / dsh / minimax + 动态段（`custom:<id>` / aider）⇒ 严格 JSON
   校验面**。codex 归 strict-json 的**机器级依据**：`--output-schema` 吃**文件路径**
   （codex 0.179.0 help 实读 + schema 文件缺席时 codex 自报「Failed to read output schema file」）
   ⇒ 要走 schema 面就得上生产路径落盘 schema 文件（新临时文件生命周期面）—— 本轮不做，另立单。
   ③ **真机样例已入仓**（此前口径「无真实运行样例」作废）——
   `adapters/__fixtures__/task-1797914438765_3/`（claude 2.1.354 · `--json-schema` 一条成功回合 +
   一条 `--resume` 续会话回合；终局结构化结果在 result 信封的 `structured_output`，assistant 正文
   **可能没有 JSON** ⇒ claude adapter 把它上送成最后一条 message）、
   `adapters/__fixtures__/task-1797916649390_17/`（codex 0.179.0 · `--output-schema <FILE>` 一条成功回合；
   终局 JSON 在 `agent_message` 正文里）。守卫测试同一文件（**20 例** = 11 例 + S3 9 例）。
   ④ **manifest 升档**：claude 的 `finalStructuredOutput` 早就是 verified；codex 的**升档条件已满足**
   （真机成功回合样例已入仓），但 manifest 与 capability-registry 本轮**只读** ⇒ 升档另立单。

4. - [x] 将 runId、seq、accepted receipt、错误 phase 加入 transport 上层；保留现有总/空闲超时、输出预算和杀树。
   **进展（task_1797448002479_1 核验）**：transport 上层已落 —— `TransportPhase`（prepare /
   launch / running / settling / cleanup 词表，probe 归 detector 层不越界）、`TransportRunReceipt`
   （`status:'accepted'` + runId/kind/binary/startedAt，受理 ≠ 完成钉点）、`TransportAcceptedEvent`
   （流首受理事件）、`SpawnOptions.runId`（调用方注入）与 `TransportRunContext`（runId/seq 可选
   字段，挂 message/tool_*/session/done/error 六类既有事件）。口径：run 上下文按
   `SpawnOptions.runId` 是否注入决定启用与否 —— 不注入则流形状与引入前逐字节一致（零回退）；
   进程**拉起成功后**才发 accepted（prepare / 工厂失败无受理）；seq 在事件泵唯一出口单点编号
   （严格从 1 递增，无重复无乱序）；失败 error 在失败点自报 phase（总/空闲超时、输出预算、
   杀树等分支本轮未动，行为零回退）。守卫测试
   `src/app/__tests__/cli-transport-run-context-p0.test.ts`（7 例：缺席零影响 / receipt 形状 /
   runId 贯穿 / seq 递增 / prepare·launch·running·settling 相位 / 无受理不发 accepted）。
   UI 消费（accepted 不显示为完成）不在本刀，待后续任务接线。
5. - [x] 公布 Stratix MCP 实际版本与传输矩阵；保留 `task_result/list/wait` 为统一外部结果面。
   **进展（task_1797518246087_104 核验 · 数字与行号于 task_1797894463867_8 按当前代码复核 · 主面件数于 task_1798252386551_8 随 §2.77 新增工具同步为 80）**：能力已落地并逐条实证 —— ① **world_snapshot 的 server 段**：
   `McpHost.serverIdentity` 可选端口（`stratix-gateway/mcp/types.ts:1604`）投影回执**顶层** `server` 段
   （`build` / `started_at` / `tool_count` 三键），组合根取值器 `mcpServerIdentity`
   （`stratix-gateway/index.ts:1174`）由公共端点（`:1282`）与副驾端点（`:1376`）挂**同一个实例**（事实源 =
   既有 `captureRuntimeIdentity`）；守卫 `mcp/__tests__/server-version.test.ts` **9 例全绿**（注入指纹跟随 /
   回 git commit / 双缺回 null / 端口缺席不发键 / compact 后三键存活 / `tool_count` 恒等注册表 80 件）。
   ② **外部结果面三件在册**：`stratix_task_result` / `stratix_task_list` / `stratix_task_wait`
   （`mcp/tools/task.ts:3543` / `:3586` / `:3765`），当前注册表 **80** 件且三件命中，result 动词
   **唯一**（无第二个读结果面）。③ **SPEC 对照**：§5.6 三个发现口径（server 段 / initialize 的
   `serverInfo` / `GET /api/health` 对照）与 §2.1 的 server 段描述、返回示例逐条对上实现；传输矩阵三视图
   当前口径 = 主面 **80** 件 / 副驾 **60** 件 / worker stdio **10** 件（`mcp/worker.ts:38-53` 白名单逐项
   10 件，§2.0.3 亦写「10 件」；副驾 60 = `src/stratix-gateway/mcp/copilot.ts` 的 56 件字面量 +
   `...MEMO_MCP_TOOL_NAMES` 展开的备忘录 4 件）。**实例偏差**：本机常驻服务（127.0.0.1:7724）build = `9cdb6560`
   （master HEAD `befc4fb2` 的祖先 ⇒ build 落后 master），但该 build **已含** v1.76 的 server 段代码
   ⇒ **server 段当前即已对外可见**（主面与副驾端点的 world_snapshot 实测均带三键），真正待下次重启才变的是
   `build` 指纹本身；本次未重启任何服务。**遗留**：§5.6 传输矩阵表把 worker 件数写成「11 件」，与实现（10）
   及 §2.0.3（「10 件」）不符 —— 纯文档笔误，在本任务写范围（`docs/AGENT-COMPAT.md` + `reports/weak-model/**`）
   之外，留待文档修订任务更正。**已更正（task_1797848993008_18 · 文档修订单）**：`docs/MCP-SPEC.md` §5.6 的
   worker 白名单已改「10 件」、`tool_count` 已按注册表件数对齐，并新增 MCP 协议版本 `2024-11-05` 一行；
   当前口径以 `docs/MCP-SPEC.md` §5.6 与 `docs/agent-compat-matrix.md` §1 为准（`npm run check:compat-matrix` 钉住）。
   **本条件数/行号已随代码复核（task_1797894463867_8）**：主面 80 / 副驾 60 / worker 10 三个数与三处行号
   逐字对齐当前源码，并由 `scripts/design/compat-matrix-check.mjs` 的四道新守卫钉住（副驾件取**展开后**的
   有效数、包版本 ↔ `docs/agent-compat-matrix.md`、`MCP_SERVER_VERSION` ↔ 包版本、协议版本暴露面口径）；
   该脚本已挂进 `.github/workflows/ci.yml` 的 `contract` 作业 —— 公布面漂移不再等人想起来才被发现。
6. - [x] Omarchy 只接**公开探测与来源分类**；「安装 / 登录入口」归属 OS 与原 CLI 一侧、**本仓不实现**；执行仍走受控 Adapter。
   **进展（task_1797444860067_17 核验）**：公开探测面已落 —— 探测词表 `omarchy`（installSource
   分类 `/usr/share/omarchy/`、`~/.local/share/omarchy/` 一族）+ 认证指示面登记
   （agent-detector-auth 只查存在性）；执行链未为 omarchy 开任何旁路，仍走受控 Adapter
   （本任务未改任何 adapter，组合根约束维持）。
   **口径归位（task_1797896389145_18 核验 · 与实现逐字对齐）**：本条只覆盖**三件事** ——
   ① **公开探测**（`which` + 通用 `--version`）；② **来源分类**（`installSource` 记 `omarchy` 一族，
   判据见 `src/app/services/agent-detector.ts` 的 `classifyInstallSource`）；③ **执行走受控 Adapter**。
   **「安装 / 登录入口」不在本仓**：安装由 Omarchy 自己管（§6.1 的 `omarchy install` / `omarchy mise install`、
   §6.2 的统一管理），登录与账号由**原 CLI 自己的登录态**管（§6.3「借力，而不是再管一份」；同节的
   「特别边界」明写 hidden 的 `account exec/home/state/transfer` 不作公共依赖）⇒ 本仓对这两个入口
   **零实现**，也不把 Omarchy 的**命令面**（`omarchy` / `omarchy-agent-*` 一族）当执行面 ——
   Omarchy **发行目录里带的 CLI**（claude / kimi …）是普通 CLI，与其他 CLI 同权，只被通用
   `--version` 探针问一次；**Omarchy 自己的命令**本仓一条都不碰。
   **实证（task_1797896389145_18）**：真实路径夹具
   `src/app/services/cli-transport/adapters/__fixtures__/task-1797896389145_18/`（`/usr/share/omarchy/bin/…` 一族）
   + 守卫 `src/app/__tests__/agent-omarchy-probe-e2e.test.ts` ——
   ① 夹具里的真实路径形态判 `installSource='omarchy'`，且**同路径形态**下 mise / npm-global /
   system-path 判据**不回退**（判据优先级被守卫钉住）；
   ② 探测链只发 `which` 与通用 `--version`（命令集逐条等于夹具预期，多一条即红），**零** omarchy
   命令面，omarchy 路径只作数据出现在分类结果里、**不进任何 argv**。
   ⇒ 本条的勾选**不含**「安装 / 登录入口」，也不含任何 Omarchy 登录态实测（§9 相关项仍记未验证）。

**验收**：**内置七家** Adapter 的能力表与代码一致（aider 与 `custom:<id>` 不在七家词表内，其口径见上方「具名排除」，不许沉默缺席）；每家至少一个真实版本样例；取消无孤儿进程；重复 idempotency key 不重复派单；accepted 不被 UI 显示为完成。

### P1：统一授权、SecretRef 与更多 CLI

1. 在 `runtime.ts` / `service/boot.ts` 注入 run-scoped tool policy 与 MCP grant；缓存目录不继承权限。
2. 增加 env/file/exec/store SecretRef；Linux 可选 libsecret exec provider，禁止 argv 和日志泄密。
   **进展（task_1797532214727_9 核验）**：SecretRef 判别联合已落地（`src/app/services/secretref/`：
   `types.ts` / `parse.ts` / `target-env.ts` / `store.ts` / `resolve.ts` / `node-io.ts` / `node.ts`）——
   `env`（现状形状，逐字兼容：不解析、不注入）/ `file`（首行 trim；**相对路径基准写死为解析服务的工作目录**）/
   `exec`（stdout trim；默认 5s、上限 60s，超时杀进程**不悬挂**；不经 shell）/
   `store`（**可插拔**注册表；后端不在 ⇒ 明确报 **capability 缺失**，不猜、不静默降级）。
   接线落在**自声明路由的 `apiKeyEnv`**（`src/app/services/cli-transport/dsh-endpoint.ts` 解析 +
   `adapters/dsh.ts` 的 prepare 注入）：`apiKeyEnv` 接受 `string | SecretRef`，字符串与 `{kind:'env'}`
   **逐字等价**（零回退）；`file`/`exec`/`store` 的值在 spawn 前解析出并**只**注入子进程环境（通道名 = `apiKeyEnv`）。
   红线守卫 `src/app/__tests__/secretref-guard.test.ts` 钉死四条出口（argv / 日志 / 回执 / 事件序列化）里
   **不许**出现凭据值。**未接**：组合根（`service/boot.ts`）本单未注册 store 后端 ⇒ 生产上 `store` 形状
   明确报 capability 缺失（属**如实**，能力确实还没接）。
3. 安装 Gemini 后采真实事件样例再接；Aider 以 generic text/edit Adapter 接入，不抬升能力等级。
4. 扩展 `custom.ts` 的声明式 dialect，但仍不经 shell；会话、stdin、schema、权限均按 capability 开放。
   **进展（task_1797729270906_42 核验）**：四面声明式接线落地（`adapters/custom.ts`，全部**不经 shell**）——
   面① session（`session: {kind:'resume-flag', flag}` 声明 ⇒ `<flag> <sessionId>` 成对进 argv；
   未声明 ⇒ 旧逐字「buildArgs 忽略 sessionId」）/ 面② stdin（`stdinPayload:true` ⇒ prompt 走 stdin 管道，
   P1-4 既有接线）/ 面③ schema（`responseSchema` ⇒ parseLine **本地校验**，失败返 error 事件；
   **不声明 `responseSchemaSupport`** —— CLI 旗标能力没有旗标事实不许声明）/ 面④ permission
   （`permission: {mode}`，词表 `deny|ask|scoped-allow` 对齐 §7.3；custom 是**如实记账**面 ——
   本仓不代注入权限旗标，权限执行归 CLI 本体）。每面带门禁纯函数：声明 → 放行；未声明 →
   结构化拒（`capability_unsupported`，与 transport 拒码同字面量）。registry/manifest 同步：
   `deriveCustomCapabilityFacts`（探针反推「声明 ↔ 代码一致」）+ `verifyCustomCapabilityConsistency` +
   `projectCustomManifestCapabilities`（五值证据状态投影；不冒充、未声明面一律 unsupported）。
   契约测试 `adapters/__tests__/custom-p1-four-faces.test.ts`（4 面 × 放行/拒 = 23 断言，**零真 spawn**
   纯函数直调）；基线钉子保持（custom-dialect / adapter-capability-contract / custom-p1-4-wiring /
   cli-transport-manifest 全绿）。**未接**：生产装配（main.ts / chat-service 禁改）与 session/permission
   的 runtime 传导（runtime/transport 禁改），与本条 P1-4 先例同口径 —— 声明面已开，传导归后续接线单。
5. 将 persona、项目 AGENTS、动态任务上下文分载体并设预算；Skills 按需加载且记录 revision。

### P2：持久 harness、ACP 与按需 A2A Client

1. 新增 ACP Adapter，统一 steer、permission、cancel、resume、native session mirror；不要把 ACP 与 CLI backend 混成同一 capability。
2. OpenCode serve / Codex app-server / 各 Agent SDK 只在真实需求出现时分别适配，保留厂商特有能力。
3. 若需接外部独立 Agent 服务，实现 A2A Client 的 Agent Card、Task、Artifact、取消、认证和幂等映射。
4. 若 Omarchy 上游提供公开、版本化的 per-account headless 接口，再增加对应账号后端；不依赖 hidden 命令。

### P3：远程暴露与高级互操作

只有明确需要外部系统调用 Stratix 时才做 A2A Server、push webhook、多绑定、多租户认证和远程任务生命周期。单机本地 CLI 兼容不以此为前提。

### 组合根与禁止项

- 新实现由 `src/stratix-gateway/service/boot.ts` 组装；core 保持零 IO。
- `task-driver.ts` 继续只仲裁编排权，不吸收进程逻辑。
- `eval-optimize-agent.ts` 继续复用同一 transport，不为 worker/reviewer 另开 CLI 通道。
- 不再新建一套与 `cli-transport` 平行的“ADP 实现”；可吸收 `docs/protocol/ADP_v1.md` 的 Manifest/Envelope/Permission 思路，但落点应在现有模块。

---

## 9. 待验证清单

- 各已装 CLI 的真实模型端到端运行、流式事件、错误帧和会话恢复：**未验证**，本次只验证版本/help 与官方资料。
  - **opencode 例外（task_1797632946535_6 补第一刀）**：版本 / help / 凭据面 + **失败回合的错误帧**已采真机样例并落仓
    （`src/app/services/cli-transport/adapters/__fixtures__/task-1797632946535_6/`，opencode **v2.6.4** 实测；采集命令与绕法见该目录 README）。
    实测事实：`run --format json` 的一行 = `{type,timestamp,sessionID,…}`，载荷在**顶层 `part`**（不是旧 SDK 的 `properties.part`）；
    错误信封 2.6.4 换成 `{type,message,status,response.body}`（限流帧另带 `retryAfterMs`）；
    受管服务默认端口 **49374**（`opencode service set port <port>` 可改，**不是** 2.5.x 时代的 4096），且 `--server <url>` 需 `OPENCODE_PASSWORD`。
    ⇒ 契约测试 `adapters/__tests__/opencode-e2e-fixtures.test.ts` 钉住这些形状（家族 A / 家族 B 判别 + 错误信封逐字段），
    能力声明同步升到 **2.6.4**（`OPENCODE_ADAPTER_CAPABILITY`），429 归一为 `error{rate_limited}`。
    **仍未验证**：一次**成功**的模型回合（`text` / `tool_use` 载荷的真机形状）—— 本机三条路径全被上游拒
    （`ANTHROPIC_API_KEY` → `invalid x-api-key` 401、`DEEPSEEK_API_KEY` → `authentication_error` 401、
    `opencode/*-free` 免费额度 → `provider.free-limit` 429）⇒ 本轮**没有**成功回合样例；
    以及带真实会话 id 的**续接**（resume）回合。
- Gemini CLI、Aider：本机未安装，全部运行能力**未验证**。
- Kimi stream-json 的完整事件兼容与 `session.resume_hint`：帮助/文档可见，实际任务**未验证**。
- Codex 0.174.0 是否提供稳定 MCP Server：本任务未确认；不要把 app-server 写成 MCP。
- Omarchy 登录、账号切换、用量采集、自动切换、跨机复制：未执行，**未验证**。
- Omarchy hidden `account exec` 的长期兼容性与并发语义：未验证，且不应作为公共依赖。
- systemd linger、无图形会话 Secret Service、pkexec 实际弹窗、grim/omasnap 实际截屏：未验证。
- Stratix 相关能力最终合并到哪个分支：需在实施前重新核对，尤其结果信封、driver 与 eval-optimize 文件。

---

## 10. 最终架构判断

Stratix 不需要在“自研 Agent 框架”和“适配所有 CLI”之间二选一。最合理的形态是：

```text
外部 driver / 人类 / 其他 Agent
              │
       Stratix MCP + HTTP
              │
   driver 仲裁 / task / session / result
              │
        统一 AgentAdapter
       ┌──────┼────────┬─────────┐
       │      │        │         │
   本地 CLI   ACP    SDK/HTTP   A2A Client（可选）
       │      │        │         │
  原 CLI 登录/账号，Omarchy 上复用公开安装与账号入口
```

**一套任务与结果真相，多种执行后端；安装与登录尽量交给 OS/原 CLI，权限、生命周期、审计和结果由 Stratix 自己负责。**

---

## 11. 标准问进度动作（已落地：session_tail + `stratix_task_ask_progress`）

增补（@since task_1798252386551_8 · mission_1798252243929_3）；口径抄 `reports/design/executor-capability-matrix.md` §2.1–§2.3。

**① session_tail 事件（schema v1）** —— 与 `task_started / step / output_tail / completed / failed` 同列的**新事件类型**，
来源与 output_tail **正交**（output_tail = worker stdout 尾部；session_tail = 执行体**自己会话存储**的尾部 ——
配额耗尽这类真因只写在会话里，stdout 一字不提）。载荷键：`executor`（执行体）/ `executorSessionRef`（执行体会话引用）/
`tail`（尾部正文）/ `tailCount`（条数）/ `sourceTime`（尾事件时间 ms）/ `truncated`（截断标记）；
信封 `session_id / seq / type / created_at` 沿用既有口径。死体与活体**同一 schema** —— 问进度与验尸共用一条读口。

**② 截断规则（v1）** —— 尾 N 条（N = 20 缺省，env `SX_SESSION_TAIL_N` 可调）→ 每条取 type/role + 正文**前 200 码点**
（超出打 `…`）→ 整条尾部上限 **8000 码点**，超出**从头部丢条、保尾部**（结论在末尾，不截头）。

**③ 分派规则（四条支路）** —— 能力表是**单源静态表**（`src/core/session/executor-capabilities.ts`；六执行体 ×
canSteer / canReadSession / canProbe，值照矩阵 §2.1）：活体 + canSteer=yes（kimi / openclaw / opencode）⇒ `steer`
（经**既有 steer 通道**投「报告当前进度（不中断主轮）」）；活体 + 其余（claude-code / dsh / minimax 通道面）⇒
`read_tail`（只读尾部，**不打扰**）；死体（completed / failed / cancelled）⇒ `autopsy`（验尸读尾，同一 schema）；
其余相位 / 读不到尾部 ⇒ `fallback`（回既有 `output_tail`）。回执恒带**能力判定 + 实际支路**（留证）；
认不得的执行体按「什么都不行」兜底（不拿没验证的假设去打扰活体）。

**④ 落点与未覆盖** —— 事件类型与归一 `src/core/session/{types,machine}.ts`；截断与读面 `src/core/session/session-tail.ts`；
写口 `src/app/services/task-session-recorder.ts`（`sessionTail()`，独立硬顶 20 条/会话）；工具
`src/stratix-gateway/mcp/tools/ask-progress.ts`。**未覆盖**：把执行体存储读成尾部条目的**捕获器**尚未接线 ——
读口读到的是已落库的 session_tail；捕获器落地前读不到尾部时如实回落到 output_tail。

---

## 12. 标准化接入协议（已落地：探针 T1–T5 + 验证套件 V1–V6）

增补（@since task_1798348032321_13）；把 `reports/design/executor-capability-matrix.md` §2.4 的标准化接入协议草案
（探针步骤 → 能力声明 → adapter 配置 → 验证套件 → 黑盒降级默认）落地到代码与实跑留证。

**① 探针（T1–T5）** —— `src/stratix-gateway/mcp/tools/executor-probe.ts`：逐执行体只读证据搬运
（存储定位 / 尾读 / 注入口 / 探活 / 死会话反查）+ 判据纯函数（`judgeT1Storage` … `judgeT5DeadReadback`）+
三格能力推导与黑盒降级默认（`deriveProbeCapabilities`：T1 没定位到 ⇒ 三格全 no；unknown 落最保守档并记降级成因；
「明确没有」（fail）是实测结论，不计入降级账）。

**② 验证套件（V1–V6）** —— `src/stratix-gateway/mcp/tools/executor-verify.ts`：V1 矩阵自检 / V6 无侵入性验证是
机械自检（代码侧能力表 18 格词表检查 / 命令清单逐条扫写命令）；V2–V5 吃探针实测（适用对象 = T1 pass 的执行体）。
与 MCP 工具面同一份代码，编排脚本直接 import 复用。

**③ 编排脚本（副驾可执行）** —— `scripts/executor-onboard-verify.mjs`：node 直接跑全七家；
「一次扫描、一份证据」（证据搬运口注入套件，探针报告与读口留证来自同一次观测）；
`--kimi-home <dir>` 让 kimi 探针走隔离 HOME 实测（不写执行体真实存储），`--probe-cli-flags` 只读探一次
`<cli> --help`；`--strict` 有非 pass 项即非零退出。

**④ 实跑报告** —— `reports/executor-onboard/2026-12-27-verify.md`：七家全跑，V1–V6 全 pass。
kimi 四步全真实（隔离 HOME 下真跑活会话 + 镜像死会话反查，T1/T2/T4/T5 pass、T3 partial storage-only）；
openclaw sqlite 全链真实（T5 反查到 5 个死会话）；claude-code T3 **fail** = 存储面与通道面都探过、
明确没有注入口（实测结论，如实落账）；codex / minimax 未安装 ⇒ 黑盒降级；dsh / opencode 各有 unknown 项
（死会话无样本 / 存储不新鲜），成因照实记。能力级（registry）↔ 证据态（manifest）↔ 实跑观测的三面对照见报告 §3。
