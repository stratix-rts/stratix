# DSH-INTEGRATION-PLAN — DeepSeek Harness 三桥集成（A/B/C）

> 状态：**已冻结**（2026-11-02 07:35，用户拍板「ABC」三档并行）
> 前置事实：v3.1 已发（service 常驻 + Electron 壳 + MCP/REST/WS 三外面）；dsh 生态实测 dsh-plugin topic ~25,959 仓库、活跃；dsh 自我声明 dev preview、必有破坏性变更
> 原则出处：docs/SERVICE-SPLIT-PLAN.md 七铁律继续生效（尤其铁律 1：WorldState 真相源在 Stratix core）

## 0. 决策记录

- **不整体搬家**：深采纳 = dsh session log 成为事实源，撞铁律 1；且 dev-preview 兼容风险不可控。主权（mission/task/WorldState 状态机）留在 Stratix core。
- **三桥并行**（用户 ABC）：
  - **桥 A（worker 化）**：dsh 作为第四种 CLI worker 接入 cli-transport，与 claude/kimi 平级
  - **桥 B（插件化 spike）**：Stratix 包成 dsh plugin，生态反向可达
  - **借逻辑（C）**：dsh 四条工程模式写进 MCP-SPEC v2，无依赖

## 1. 桥 A：dsh worker adapter（task_088）

- 新 adapter `src/app/services/cli-transport/adapters/dsh.ts`：拼参 + 解析行，实现既有 CliAdapter 端口
- 启动方式：`npx -y @deepseek-ai/dsh --profile headless`（one-shot runner 语义与 claude --print / kimi -p 同构）；先读 dsh headless 的实际 CLI 契约（参数、stdin/stdout 帧格式、退出码）再定解析器——**契约以实测为准，不猜**
- 降级：本机未安装/npx 拉不动 → spawn_failed 错误事件（对齐现有 cli-transport 错误语义），绝不假成功
- 注册进 CLI_ADAPTER_FACTORIES / custom-agent roster（照 kimi 先例）
- 验收：fake process factory 单测全路径 + （环境允许时）真 spawn 冒烟一段输出贴 md

## 2. 桥 B：Stratix-as-dsh-plugin spike（task_089）

- 新目录 `plugins/dsh-bridge/`（独立 Cordis 插件包，不进 core/gateway 依赖树）
- spike 范围（只证深浅，不做产品化）：
  1. 经 world-sync WS 连 Stratix service（协议 docs/WORLD-SYNC.md）
  2. 注册 **world_snapshot 单工具** 进 `ctx.tools`（读投影，不写）
  3. 在真实 dsh 实例里跑通：agent 问世界态 → 工具返回真 units
- 产出必须含：集成面实测记录（Cordis 插件最小形状、ctx.tools 注册契约、加载方式）+ gap 清单（离全 8 工具/写命令还差什么）+ 是否值得产品化的一句判断
- 验收：dsh 实例内工具调用成功输出贴 md；gap 清单非空且具体

## 3. 借逻辑：MCP-SPEC v2 章节（task_087）

docs/MCP-SPEC.md 增补 v2 设计章（只设计，不实现），四条模式逐一对照现有 8 工具给落地草案：
1. **waterfall 工具管线**：pre-execute（准入/审计/origin 校验）→ execute → post-execute（回读核对强化位）三段守卫语义；映射表：每工具哪段挂什么
2. **capability seam 三件套**：Definition/Provider/Consumer 约定（对照我们 store/dispatch/工具 的既有注入端口，规范化命名与职责）
3. **事件日志 + 投影**：WorldState 变更作为 append-only 事件流的投影语义（与 world-sync seq 的关系、重放=重投影）
4. **可逆注册**：插件式挂载/卸载不残留的注册原则（对齐 Cordis effect 卸载语义；我们 runtime/manager 的 stop() 链规范化）
- 验收：四节齐全，每节含「现状对照 + 目标语义 + 迁移草案」三段；不改任何运行时代码

## 4. 明确不做（本批）

- 不把 Stratix 状态机迁进 dsh / 不用 dsh session log 替代 WorldState
- 不引入 Cordis 运行时依赖进 gateway/core（桥 B 是外挂目录，零反向依赖）
- 不做 dsh 插件市场分发
- 深采纳评估推迟到 dsh 脱 dev-preview + 桥 B 验证生态质量后

## 5. 任务与依赖

| ID | 任务 | 依赖 |
|---|---|---|
| task_087 | 借逻辑：MCP-SPEC v2 四模式设计章 | 无 |
| task_088 | 桥 A：dsh worker adapter | 无 |
| task_089 | 桥 B：Stratix-as-dsh-plugin spike | 无 |

三单全并行（worker ≤3 正好一波）。087/089 纯增量文档+外挂目录，088 动 cli-transport（新增文件为主，adapters/index 出口小改）。

## 6. 模型端点与凭据（task_219）

> 状态：**已实施**（2026-12-07）。本节把 dsh 从「只能用官方 DeepSeek 账号」变成「模型端点可配置」。
>
> **why 需要**：dsh 出厂把默认模型钉在 `deepseek-official:deepseek-flash`（官方 DeepSeek 账号）——
> 没有 DeepSeek 凭据的任务一律 `MISSING_CREDENTIAL` 失败 ⇒ 改造前 dsh 角色在 Stratix 里**跑不了真实任务**。
> owner 口径：「模型调用一律优先走 new API（OpenAI 兼容网关）」「凭据不落明文」。
>
> 实现落点：纯函数 `src/app/services/cli-transport/dsh-endpoint.ts`（解析 / 渲染，零 IO）、
> 文件 IO `src/app/services/cli-transport/dsh-endpoint-patch-node.ts`（覆盖层落盘，幂等 + 原子替换）、
> adapter `adapters/dsh.ts`（拼参 + `prepare` 钩子）、service 接线 `stratix-gateway/service/task-execution.ts`。

### 6.1 配置方法（两个环境变量）

| 变量 | 取值 | 缺省 | 作用 |
|---|---|---|---|
| `STRATIX_DSH_MODEL_ENDPOINT` | 一段 JSON（见下） | 未设 = dsh 出厂路由 | 切默认模型：经 `--patch` 覆盖层声明一条**自声明路由** |
| `STRATIX_DSH_RUNNER` | `npx` \| `local` | `npx` | 运行器：`npx -y @deepseek-ai/dsh` / 直接跑 PATH 上的 `dsh` |

JSON 示例（**占位地址** —— 请换成你自己的 OpenAI 兼容网关）：

```json
{
  "provider": "openai-gateway",
  "displayName": "OpenAI-compatible gateway",
  "api": "openai-completions",
  "baseURL": "https://gateway.example/v1",
  "model": "your-model-id",
  "apiKeyEnv": "STRATIX_GATEWAY_API_KEY",
  "contextWindow": 200000,
  "maxTokens": 32000,
  "maxTokensField": "max_tokens"
}
```

字段口径：

| 字段 | 必填 | 规则 |
|---|---|---|
| `provider` | ✅ | 路由名（覆盖层里 `providers` 的键）：`/^[a-z0-9][a-z0-9-]{0,63}$/` |
| `api` | ✅ | 线协议，只许 `openai-completions` / `anthropic-messages` / `openai-responses`（大小写敏感） |
| `baseURL` | ✅ | http/https 绝对 URL；**不许**带用户名密码、查询串、片段 |
| `model` | ✅ | 模型 id：`/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/` |
| `apiKeyEnv` | ✅ | **凭据引用 = 环境变量名**：`/^[A-Za-z_][A-Za-z0-9_]{0,127}$/` |
| `displayName` | ❌ | 1–80 字符、单行；缺省用 provider |
| `contextWindow` / `maxTokens` | ❌ | 正整数；缺省 200000 / 32000 |
| `maxTokensField` | ❌ | 写进 `compat.maxTokensField`（如 `max_tokens`）；`/^[a-z_]{1,40}$/` |

**两个变量都没设 ⇒ 行为与 task_219 之前逐字相同**（argv 一个字节都不变）。
配置**非法** ⇒ 记一条告警（`[task-execution] STRATIX_DSH_MODEL_ENDPOINT 配置无效，dsh 按出厂路由运行：…`）
并**不配端点** ⇒ dsh 走出厂路由 ⇒ 没有 DeepSeek 凭据就如实 `MISSING_CREDENTIAL`（**不吞错、不假装配好了**）。
告警文案里**不会出现原始 JSON**（配置串里可能混着密钥）。

### 6.2 凭据规则（安全线）

1. **只写变量名**：`apiKeyEnv` 的值是**环境变量名**，不是密钥。
   dsh 运行时从**进程环境**解析它的值（headless profile 里 `credentials` 插件是 disabled 的 ⇒ 环境变量就是全部凭据面）。
2. **值不落 Stratix 的明文**：service 进程环境里的凭据变量被 dsh 子进程**原样继承**
   （`node-process.ts` 的 `{ ...process.env, ...options.env }`）—— Stratix 自己**不需要、也不许**读它的值。
3. **JSON 里出现密钥会被拒**：端点配置只认上表那 9 个键；出现任何未知键 ⇒ **当场报错并点名那个键**
   （例：`未知字段「apiKey」——端点配置里不许放密钥，凭据只写环境变量名 apiKeyEnv`）。
4. **错误文案绝不回显传入的值**：所有解析错误只含**字段名与规则** ⇒ 密钥进不了日志。
5. **覆盖层文件里没有秘密**：渲染只认白名单字段，只写 `apiKeyEnv` 的**变量名**；
   文件权限 `0o644`（正因为里面没有秘密）。

### 6.3 `local` 运行器

`STRATIX_DSH_RUNNER=local` ⇒ 直接跑 PATH 上的 `dsh`（argv 去掉 `npx -y <包>` 两段）。
why 要这条快路径：本机实测 `npx -y @deepseek-ai/dsh --version` 冷启动 **81 秒**（父会话 2026-12-07 实测），
而 PATH 上已装 dsh（mise 装的 0.2.2-rc.5）时直接跑它是**秒级**。

### 6.4 「0.2.2-rc.5 实测」表

前半段 = 父会话 2026-12-07 13:00 给出的实测事实；后半段 = 本单探针（`scripts/dsh-endpoint-smoke.ts`）的逐项结果。

| # | 事实 | 出处 |
|---|---|---|
| 1 | headless profile 由 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-headless` 两个 bundle 组成；树里有 `llm-pi-ai`（插件 `@deepseek-ai/dsh-llm-pi-ai`）与 `agent-default-model`（`{provider: deepseek-official, model: deepseek-flash}`） | 父会话实测 |
| 2 | 启动器旗标 `--patch <path>`（可重复）在 profile 层之后叠加一层 YAML；用法 `dsh --profile headless --patch ./x.yml --json "<task>"`（启动器旗标在前，app 旗标在后，任务文本是最后一个位置参数） | 父会话实测；本单探针 argv 断言一致 |
| 3 | `llm-pi-ai` 的 `providers.<路由名>` 可以声明一条 pi-ai 不认识的自声明路由（`apiKeyEnv` / `api` / `baseURL` / `models`）；`agent-default-model` 的 `provider` 写路由名即可切默认模型 | 父会话实测；仓里现成样例 `plugins/dsh-bridge/llm-example.patch.yml` |
| 4 | `apiKeyEnv` 的值是**环境变量名**；headless profile 里 `credentials` 插件 disabled ⇒ 环境变量就是全部凭据面；变量没设 ⇒ `turn_end reason.kind=error`，stderr 一行 `dsh: MISSING_CREDENTIAL: …`，exit 1 | 父会话实测；本单探针第 4 项复现 |
| 5 | 带覆盖层实跑：桩上游收到 `POST /v1/chat/completions`，`Authorization: Bearer <环境变量的值>`，请求体 `model` = 配置里的模型 id、`stream: true`；stdout 是 NDJSON 运行事件；exit 0 | 父会话实测（3.1 秒）；本单探针第 2/3 项复现 |
| 6 | 会话恢复：`--session-id <id>` 续跑 ⇒ 事件里 `turn: 2`，历史带上；会话落在 `$DSH_HOME/sessions/<cwd 路径转写>/<session-id>/session.v4.jsonl.zstd`（**按 cwd 分目录**） | 父会话实测；本单探针第 7 项复现（turn=2），会话目录布局也核对过（cwd 转写成 `--tmp-…-workspace--`） |
| 7 | headless 给模型的工具 23 个（`bash` / `create_goal` / `edit` / … / `write` / …）；`write` 的入参名是 `file_path` 与 `content`（不是 `path`）；桩上游发一个 `write` 工具调用 ⇒ 文件真的落在 cwd 里，`tool_result.status=completed` | 父会话实测；本单探针第 6 项复现（`stub-proof.txt` 真落盘） |
| 8 | 沙箱：`sandbox-policy.mode = process.env.DSH_PERMISSION_MODE ?? 'workspace-write'`，`workspaceRoot = process.cwd()`；`--add-dir <绝对路径>` 可加可写根 | 父会话实测；本单探针第 6 项间接复核（cwd 内可写） |
| 9 | 本机 `dsh` 0.2.2-rc.5 由 mise 装在 PATH 上（service 进程的 PATH 能解析到）；`npx -y @deepseek-ai/dsh --version` 冷启动实测 81 秒 | 父会话实测；本单探针确认 PATH 上的 `dsh --version` = 0.2.2-rc.5（**冷启动 81 秒未复测**） |

**探针逐项结果**（`npx tsx scripts/dsh-endpoint-smoke.ts`，桩上游 = 本机 OpenAI 兼容桩，退出码 0 = 全过）：

| # | 检查 | 结果 | 证据摘要 |
|---|---|---|---|
| 1 | argv 与覆盖层文件 | ✅ | `['--profile','headless','--patch','<patchDir>/model-endpoint.patch.yml','--json','SMOKE_TEXT']`；覆盖层内容 == `renderDshModelEndpointPatch(endpoint)` |
| 2 | 凭据按变量名 | ✅ | 桩收到 `POST /v1/chat/completions`；`model` == 配置的模型 id；`stream === true`；`Authorization` 存在且与变量值一致（**值不打印**） |
| 3 | 事件流 | ✅ | `session → message → done`；sessionId 非空；`done.exitCode = 0`；最后一条 message == 桩回的文本 |
| 4 | 缺凭据如实失败 | ✅ | 事件 `session → error → error`；**没有** `done`；stderr 尾巴含 `MISSING_CREDENTIAL` |
| 5 | 取消 | ✅ | 桩挂起 + 2 秒后 `abort()` ⇒ `error{code:'aborted'}`；1 秒后 `ps -eo args` 里带覆盖层路径的进程数 = 0 |
| 6 | 工具回路 | ✅ | 事件 `session → tool_use(write) → tool_result → message → done`；`stub-proof.txt` 真落 cwd 且内容匹配 |
| 7 | 会话恢复 | ✅ | 复用 sessionId 续跑 ⇒ 原始 stdout 行 `{"type":"status","phase":"turn_start","turn":2}` |

**本单实测到的、与上表略有出入之处**（诚实记录）：

- **每轮是两次上游请求**（不是一次）：桩在第 3 步那一轮收到 **2** 次 `POST /v1/chat/completions`
  （两次的 model / stream / Authorization 都一致）。dsh 在一个 turn 里发了两次模型调用。
- **缺凭据时的错误文案比父会话记录的更具体**：`turn_end` 的 reason 消息是
  `llm-pi-ai: no credential for provider route "openai-gateway"; its profile resolves <ENV>, which is not set — store <ENV> through …`，
  同时 stderr 尾巴里带 `MISSING_CREDENTIAL`（传输层把它作为 `nonzero_exit` 的错误文案）。
- **`final` 事件带 `sessionId` 与 `reason`**（不只是 `text`）——本单的 NDJSON 夹具里能看到。

### 6.5 已知缺口（本单**只记录不修**）

| 缺口 | 形状 | 影响 |
|---|---|---|
| **worktree 提交写不进主检出** | git worktree 的 `.git` 指向主检出 ⇒ 提交要写主检出的 `.git/worktrees/<name>`；dsh 的沙箱只把 cwd 设成可写根 | dsh 在 worktree 里改完文件**提交不了**（除非 `--add-dir` 指到那个路径）。**本单未做** `--add-dir` 接线 —— 需要一条「把任务 worktree 的 `.git` 目录加成可写根」的口子 |
| **检测口径仍探 npx** | `agent-detector.ts` 未改（AGENT_DETECTION_TARGETS 仍探 `npx` / `npx --version`） | 设了 `STRATIX_DSH_RUNNER=local` 而本机没装 dsh 时，**探测说「装了」但实际拉不起来** ⇒ 以 `spawn_failed` 如实失败（不假成功）。要修得改检测口径（不在本单写范围） |
| **角色级模型绑定对 dsh 不生效** | dsh headless **没有 `--model` 旗标**；模型由**进程级端点配置**决定 ⇒ `MODEL_FLAG_KINDS` 里**没有** dsh | 角色档案里的 model 绑到 dsh 角色上**不生效**；照旧由派单侧记一条「模型绑定未生效」埋点（不静默吞掉）。想按角色切模型 ⇒ 得给 dsh 造「每次派单一份覆盖层」的路径（超出本单范围） |

### 6.6 上游限流（mission_1796622577507_9）

**事故（2026-12-07 13:46，master `1d5b5390`）**：dsh 角色（端点 = OpenAI 兼容网关 → MiniMax Token Plan）额度耗尽，
结果信封 `status=failed / failureCode=cli_error / g2=null` —— dsh 0.2.2-rc.5 把上游 429 报成
`turn_end reason.kind=error`，`reason.error.message` =
`429: {"message":"已达到 Token Plan 用量上限：… (2056)","type":"rate_limit_error","param":"","code":null}`
（`reason.error.code` 是 dsh 自己的 `RATE_LIMIT`；stderr 一行 `dsh: RATE_LIMIT: 429: {…}`；exit 1），
dsh adapter 当时把它归成 `error{code:'cli_error'}` ⇒ **不进熔断** ⇒ 额度没了还会「换个任务再撞一轮」。

**现在**：dsh 的 429 经 `dshErrorEvent`（`adapters/dsh.ts`）归一 —— 顶层 `error` 事件、`turn_end reason=error`、
stderr 诊断行（`dsh:` 起头且是限流语境）三条入口同一口径：限流语境 ⇒
`error{code:'rate_limited', rateLimitKind, evidence}`，其余仍是 `cli_error`（逐字不变）。
分类**只用** `rate-limit-breaker.ts` 的 `classifyRateLimitKind`（唯一分类器，不另写正则）：
证据 = 括号内数字码（`(2056)`；采集器 `extractParenthesizedCodes` 已自 `adapters/minimax.ts` 挪到分类器旁边）
+ 文案内嵌 JSON 的 `type` / `code` 字符串值 + 整条文案。**配额耗尽**（2056 / 配额文案 / 结构化配额码）
进长窗口熔断（见 `rate-limit-breaker.ts`：MiniMax Token Plan 是 5 小时滚动窗口）；裸 429 只是 `transient`（短退避）。
adapter 只管归一 —— stdout 里出现 `error{rate_limited}` 之后的杀树与熔断归 runtime（既有契约，未改）。

探针 `scripts/dsh-endpoint-smoke.ts` 第 8 项把它钉在真机上（桩 `STUB_STATUS=429` ⇒ 真实 dsh 必须吐
`rate_limited / quota_exhausted`、没有 `done`、进程退出）；夹具在
`adapters/__fixtures__/mission-1796622577507-9/`，单测 `cli-transport-dsh-rate-limit.test.ts`。

**CC 通道那半（B 半，同单）**：Claude Code 的 stdout `api_retry` 重试通知只带 `error:"rate_limit"`、没有配额文案 —— 配额原文只在它自己的
会话转写里。现在 stdout 一出现重试通知，adapter 的 `isRetryNotice` / `diagnoseRetry` 两个可选钩子就去转写里取最近一条
`system/api_error`，交给既有唯一入口 `detectRateLimit` 分类：**配额耗尽在头一两条重试通知内即终局**
（`error{rate_limited, quota_exhausted}`，立刻杀树、进长窗口熔断，不再空等 10 次重试；转写的写入可能略晚于 stdout 通知，
所以读口取「本会话、本轮内最近一条」而不与通知的 attempt 对齐）；瞬态 / 取不到 ⇒ 照旧让 CLI 自己重试
（task_278 的口径不变）。读口 `cli-transport/claude-transcript.ts`（本单唯一做文件 IO 的地方）；单测 `cli-transport-claude-retry-diagnosis.test.ts`。
