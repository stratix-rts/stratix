# W9-E14-M1 · 「worker 通道改 CC 直连」通路评估

> SAC W9 · **评估类切片**（只读代码 + 写本报告；不改码、不切分支、不动闸门）
> 评估对象：E14-M1（「`STRATIX_SESSION_REUSE=1` 打开后零功能效果」）背后真正的堵点 —— **唤醒通道本身没有会话续接能力**
> 背景三份：`reports/sac/E14-cache-dispatch.md` §4 偏差 1；`reports/sac/REVIEW5-wave-a.md` §2.1 的 E14-M1 裁决记录（含 E14-m1…m8 九条 minor）；`src/app/services/wake-adapter.ts` 现有 spawn 形态
> 评估时间：2026-12-11（Asia/Shanghai）｜工作树 `/home/hotjp/Work/stratix-sac-w9`（分支 `sac/w9-cc-direct-eval`，基线 `ef3cf566`）

---

## 0. 结论（先给建议）

**建议：条件做 —— 先开一个「真机探针切片」，再决定要不要立项实现；不建议现在就把 wake 通道整体切成 CC 直连。**

| 段 | 内容 | 判据 / 门槛 |
| --- | --- | --- |
| 段一（**推荐现在开**） | **真机探针切片**：在 Stratix 的 bwrap 沙箱内真跑 CC 两轮，量三件事 —— ①沙箱内 session 转写能否落盘、`--resume` 能否命中；②认领协议能否走通（原生 MCP 或脚本二选一）；③续接场景的 input token 是否**不高于**冷启动 | 三条**全部**成立才进段二 |
| 段二 | 若 P1∧P2∧P3 成立：立「wake 通道扩展到 claude-code」切片（**混合**形态，不是替换）；若 **P3 不成立**（上游无前缀缓存）：**不做** CC 直连，改走 §3.1.1 的「路 1 最小补缺」 | P3 是「省 token」这个立项理由的生死线 |
| 段三 | 无论段二做不做：把 E14-M1 的对外表述改对（`STRATIX_SESSION_REUSE=1` 当前**无实际复用**）—— 这是 SPEC / 文档债，不是码债（REVIEW5 E14-m7 已点名） | 与段一并行，成本 ≈ 一次文档改 |

**为什么不是「直接做 CC 直连」**：CC 直连能拿到的东西比 openclaw exec 多（真 `--session-id` / `--resume` / `--fork-session`、原生 MCP、per-turn usage），但**它带来的两个新风险恰好都踩在 Stratix 的既有边界上**——凭据面（CC 默认读 owner 自己的 `~/.claude/settings.json`，里面带个人 token 与 MiniMax 端点）与沙箱可写面（`~/.claude` 在只读根下不可写 ⇒ `--resume` 落不了盘）。这两条不先探明就动生产路径，等于用一个未验证的通道替换一个已验证的通道。

**为什么 P3（缓存）要单列**：E14 的合同目标是「会话头部跨任务吃缓存」。`--resume` 本身**不省 token**——CC 每轮仍要把整份历史重发给上游；只有上游对前缀做了缓存，续接才便宜。本机 CC 走的是 Anthropic 兼容端点（`~/.claude/settings.json` → `api.minimaxi.com`；`cc-glm-settings.json` → 本机 new-api `127.0.0.1:3000`），**这两个上游是否对前缀缓存，本次没有取证**。若不缓存，CC 直连在 token 账上**比现状更贵**，E14 的立项理由当场消失。

---

## 1. 堵点是什么（把 E14-M1 拆成可评估的命题）

E14-M1 的原始表述（`reports/sac/REVIEW5-wave-a.md:99`）：

> **开关打开后没有任何功能效果** —— `wake-adapter.ts:357-361`（reuse 分支只写日志）、`:373-387`（spawn 不受决策影响）
> 合同交付二的核心（`reuse → 复用形态命令`）与合同测试项（「on + reuse 时带 `--resume`」）**都没落地**。on 时 cold / reuse / fork 三个分支的 spawn 完全相同，唯一可观测差异是日志行和内存登记。**合同目标（会话头部跨任务吃缓存）零达成**。

把它拆成四个可分别评估的子命题：

| # | 子命题 | 现状事实 | 位置 |
| --- | --- | --- | --- |
| **Q1** | 通道能不能**指定**会话 id？ | openclaw exec **不能**（上游每轮自己 `randomUUID()`，用完即删临时 state 目录；`--session-id` / `--resume` 被拒：`OpenClaw does not recognize option`） | `reports/sac/E14-cache-dispatch.md` §5；`docs/SAC-SESSION-REUSE.md` §4.1 |
| **Q2** | 通道能不能**续接**（复用上下文）？ | 同上，不能；网关形态能但丢 `--cwd` 与 `--config-override` 且要求常驻 ⇒ 不可接 | `reports/sac/E14-cache-dispatch.md` §4 偏差 1 |
| **Q3** | 复用能**省** token 吗？ | **未取证**（取决于上游前缀缓存；openclaw exec 一轮一会话 ⇒ 现状命中恒为 0） | REVIEW5 E14-M1「缓存命中为 0，成本与 off 完全一致」 |
| **Q4** | 唤醒 worker 能不能拿到 **Stratix MCP 工具**（`stratix_task_claim` / `_complete` / `_fail` / `_question`）？ | **本机部署下没有原生通路**：`~/.openclaw/openclaw.json` 顶层键里**没有 `mcpServers`**（唯一沾边的是 `skills.entries.mcporter = {enabled:false}`），而 exec 的工具收窄清单里**明确 deny 了 `bundle-mcp`** ⇒ worker 手上没有 Stratix MCP 工具；仓内既有的 agent→MCP 通路是**脚本客户端**（`~/.openclaw/workspace/scripts/stratix-mcp.py`，纯 JSON-RPC POST） | §4.2（本报告实测，见下） |

**Q1/Q2 是 E14-M1 的直接堵点；Q3 是立项理由；Q4 是本次评估顺带挖出的第二个缺口**（与 E14 无关，但与「worker 通道」的选择强相关 —— 三条路都会撞上它）。

---

## 2. 现状盘点（事实清单，带位置）

### 2.1 wake 通道今天的 spawn 形态

```
bwrap [--unshare-pid --unshare-uts --unshare-ipc --ro-bind / / --bind <worktree> … --proc /proc --dev /dev --die-with-parent]
  └─ /bin/sh -c <pid 守卫脚本> stratix-pid-guard <host ns inode>
       └─ exec openclaw agent exec --cwd <任务 worktree> [--model <m>] --config-override '<json>' --json -- <开工 prompt>
```

- argv 唯一拼法：`buildOpenclawExecArgs`（`src/app/services/cli-transport/adapters/openclaw.ts:373-385`）。
- 沙箱形状：`buildPidNamespaceInvocation` + `defaultSandboxWritableDirs`（`src/app/services/wake-adapter.ts:576-586`；`src/app/services/cli-transport/pid-namespace-command.ts:1-40`）。
  可写集 = 任务 worktree + `<dataDir>/tmp` + `/tmp` + worktree 的 git 目录 + 公共 git 目录（`reports/sac/B06b-sandbox-ro.md` §3）；**其余全根只读**。
- 通道白名单是**硬编码**的：`wakeOnce` 第 1 步只认 `openclaw`，其余抛 `channel_not_supported`（`src/app/services/wake-adapter.ts:511-517`）。
- 会话复用决策（`src/app/services/wake-adapter.ts:552-572`）：cold / reuse / fork 三分支**只写日志**，spawn 不变（这是 E14-M1 的现场）。
- 会话凭证提取靠 exec 信封的**启发式正则**（`SESSION_ID_LINE_RE`，`wake-adapter.ts:176`）—— 换通道必须换提取器。
- 开关语义：**E16 起缺省 on**（`parseSessionReuseSwitch`，`wake-adapter.ts:96-105`），显式 `=0` 才是全链路冷启动。

### 2.2 各家通道的会话能力（`docs/AGENT-MATRIX.md` T1 表）

| 通道 | headless 调用 | 会话续接 | 备注 |
| --- | --- | --- | --- |
| **Claude Code** | `claude -p "<prompt>" --permission-mode bypassPermissions` | ✅ `--resume <session-id>`（真机两轮复验） | `stream-json` 在 `-p` 下**必须**配 `--verbose`，否则 exit 1 |
| OpenClaw（网关形态） | `openclaw agent --message … --json` | ✅ `--session-id <id>` | 需网关常驻；**无 `--cwd`、无 `--config-override`**（本次 `openclaw agent --help` 复核：选项表里确无这两项） |
| OpenClaw（**exec 形态** = wake 现在用的） | `openclaw agent exec --cwd … --json -- <prompt>` | ❌ **一轮一会话** | `bundle-mcp` 被 deny；`skills` 被清空 |
| dsh | `npx -y @deepseek-ai/dsh --profile headless` | ✅ `--session-id <id>` | task_088 真机实测 |
| Kimi CLI | `kimi --prompt … --output-format stream-json` | ✅ `--session <id>` | 文档级（未实测续接） |
| mcode | `mcode exec … --output-format stream-json` | ✅ `--session <id>` | help 实读，本轮无登录态 |

⇒ **只有 Claude Code 同时满足「headless 可用 + 会话 id 可自选 + 续接真命中 + 有 `--cwd` 等价物（进程 cwd）」**。这正是「CC 直连」被提出来的技术根据。

### 2.3 CC 直连在本机的**能力面**（本次实测 `claude --version` = 2.1.345 / `claude --help`）

可用的关键旗标（全部实读自 `--help`，非转述）：

| 旗标 | 语义（帮助原文要点） | 对 E14 的意义 |
| --- | --- | --- |
| `--session-id <uuid>` | 「Use a specific session ID for the conversation (**must be a valid UUID**)」 | **会话 id 由 Stratix 自选** ⇒ E14 的登记表能拿到自己发的 id，不必从 stdout 里猜（今天 exec 侧的 `SESSION_ID_LINE_RE` 启发式就此退休） |
| `--resume <session-id>` | 续接 | reuse 形态落地 |
| `--fork-session` | 「When resuming, create a new session ID instead of reusing the original (use with --resume or --continue)」 | **与 E14 的 fork 分支一一对应**（弃旧开新、上下文继承） |
| `--mcp-config <configs...>` / `--strict-mcp-config` | 从 JSON 文件或字符串加载 MCP server / 只用 `--mcp-config` 里的 | Stratix MCP 原生接入 + 不泄漏宿主其它 MCP |
| `--settings <file-or-json>` / `--setting-sources <sources>` | 追加设置 / 选择设置来源 | **凭据与模型面可控**（见 §4.1 风险 R1） |
| `--permission-mode <mode>` | 含 `bypassPermissions` | headless 必需（与仓内 claude adapter 缺省一致：`src/app/services/cli-transport/adapters/claude.ts:625`） |
| `--output-format stream-json --verbose` | `-p` 下必须配 `--verbose` | 逐事件 JSONL；仓内 adapter 已实现解析（`claude.ts:485-502`），`system` init 行带 `session_id`（`claude.ts:515-524`） |
| `--bare` | 跳过 hooks / 插件同步 / keychain 读取 / CLAUDE.md 自动发现；认证只认 `ANTHROPIC_API_KEY` 或 `apiKeyHelper` | 隔离面更干净，但**必须实测**它对 `Skill` / 子代理工具的影响 |

仓内已有的 CC 资产（**不是从零开始**）：`src/app/services/cli-transport/adapters/claude.ts`（669 行，已有 `--resume` 透传、`system` init 的 session 事件、限流识别）；`docs/AGENT-MATRIX.md:10` 的真机复验记录。

### 2.4 会话转写的落盘位置（**CC 直连的硬约束**）

本机实测：`~/.claude/projects/<按 cwd 派生的目录名>/<session-uuid>.jsonl`（例：`~/.claude/projects/-home-hotjp-Work-stratix/`、`…/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796456220992-4-worktree/`）。

两条后果：

1. **只读根下不可写**。Stratix 的沙箱 `--ro-bind / /` 只在 worktree / `<dataDir>/tmp` / `/tmp` / git 目录上"戳洞"（`pid-namespace-command.ts:1-40`）⇒ `~/.claude` 只读 ⇒ CC 写 session 转写会失败 ⇒ `--resume` 无从谈起。**必须**把 `CLAUDE_CONFIG_DIR` 指向一个可写目录（如 `<dataDir>/cc/<taskId>`），并把该目录加进沙箱可写集（白名单加一项）。
2. **转写按 cwd 派生目录存放** ⇒ 跨 worktree 续接（E14 的**池级**复用语义：同池不同任务 ⇒ 不同 worktree）很可能查不到转写。CC 二进制里确有 `No conversation found with session ID` / `No conversation found to continue` 两个错误串（本次 `strings` 实读），但**查找是否跨项目目录，未取证**（列为探针 P4）。若确认不跨目录 ⇒ **池级跨任务复用不可行，只有「同任务同 worktree 的返修轮 / 链 continue」能真续接**（即 E16 链层语义，而非 E14 池层语义）—— 这会显著改变 E14 的价值判断。

### 2.5 Stratix MCP 的可达性

- 端点：`POST /mcp`（`src/stratix-gateway/index.ts:574`），传输层只收 `Content-Type: application/json`、只回 JSON 帧、**不提供 SSE**（`src/stratix-gateway/mcp/transport/http.ts`）。
- **本次实测**：`curl -X POST http://127.0.0.1:7724/mcp -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'` ⇒ 正常返回工具清单（首个 `stratix_world_snapshot`）；**无 `Authorization` 头也通**（无头 worker 的常态，与 B05b 记录一致）；`GET /mcp` ⇒ 405。
- ⇒ **JSON-RPC 客户端（脚本）路径今天就能用**；**CC 原生 MCP 客户端**是否接受「只回 JSON 不回 SSE」的 streamable-http 端点，需实测（探针 P2）。

### 2.6 凭据面现状（**本次评估里最要紧的一条**）

| 文件 | 内容 | 权限 |
| --- | --- | --- |
| `~/.claude/settings.json` | `env` 块：`ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`、`ANTHROPIC_MODEL=MiniMax-M3.1-Flash`、`ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`（`sk-cp-…`，长 125）、`CLAUDE_CODE_MAX_CONTEXT_TOKENS=262144`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` … | 用户级 |
| `~/.openclaw/workspace/tmp/sac/cc-glm-settings.json` | `env` 块：`ANTHROPIC_BASE_URL=http://127.0.0.1:3000`、`ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL=glm-5.4`、`CLAUDE_CODE_SUBAGENT_MODEL=glm-5.4` | `0600` |

**后果**：CC 默认加载 user 级设置 ⇒ 一个 CC 直连的 worker 会**默认用 owner 自己的 MiniMax 端点与个人 token**跑任务（额度、账单、审计都记在 owner 头上），而不是 Stratix 期望的模型。要改到 Stratix 侧，必须显式约束设置来源（`--setting-sources`）并显式给端点/模型/token（`--settings` 或子进程 env）。

同时注意 Stratix 既有 env 策略：`resolveTaskExecutionEnv` 只挡 6 个键（`STRATIX_DATA_DIR` / `DATA_DIR` / `STRATIX_LOG_DIR` / `PORT` / `WS_PORT` / `STRATIX_CLI_ENV`），注释明写「Unrelated host variables, **including credentials** and proxy settings, remain intact」（`src/app/services/task-execution-environment.ts:1-25`），且 `node-process.ts:77` 是 `{...process.env, ...options.env}` ⇒ **service 进程 env 里的凭据今天就会流进 openclaw worker**。CC 直连不会新增这一条，但会让它更显眼（CC 会主动读 `~/.claude/settings.json`）。

### 2.7 工具面 / 权限层对比（绕开 openclaw 到底绕开了什么）

| 层 | openclaw exec（现状） | CC 直连 |
| --- | --- | --- |
| **进程隔离** | bwrap PID namespace + 只读根 + 最小可写集（B06b） | **完全相同**（同一个 `ProcessFactory` / 同一个构造器）—— 不是新增风险 |
| **工具面收窄** | `--config-override` 的 `tools.profile=coding` + **42 项 deny**（含 `secrets` / `github_publish` / `bundle-mcp` / `group:web` / `group:memory` …）（`openclaw.ts:274-326`，本次逐项计数 = 42） | 无等价物；只能靠 CC settings 的 `permissions.deny` 规则逐条近似（Bash 规则、`Read(...)` 路径规则）。**注意 deny 是"提示层"，不是能力层** |
| **无头可交互性** | 不需要 | `bypassPermissions` 下不需要交互（仓内 claude adapter 缺省即如此） |
| **MCP / 协议级权限** | 无（本机没配 MCP server） | 可挂 Stratix MCP ⇒ **工具调用仍过中央 scope guard**（票 / `scope_token` / claim epoch / fencing 一字不改）—— 这是 Stratix 真正的主权限层，CC 直连不削弱它 |
| **可读面** | 只读根 = **整个 `$HOME` 可读**（含 `~/.openclaw/credentials`、`~/.ssh`、CC 的 token 文件） | 相同（`--ro-bind / /` 不遮蔽任何路径）；差别只在 CC 的 `Read` 工具更顺手地指向这些路径 |
| **审计** | exec 信封（pretty JSON）+ Stratix 侧 stdout 尾巴 / usage / 退出上报 | CC `stream-json` 事件流（须重做 session 提取与 usage 抽取）；**openclaw 侧没有额外的审计层可失去**（本机没挂网关 ⇒ 无网关侧审计） |

**一句话**：绕开 openclaw 真正丢掉的是**那 42 项工具 deny 清单**（一道提示层的能力收窄），**不是** Stratix 的 scope guard、不是沙箱、也不是任何"openclaw 审计"。而 CC 可以用 `--mcp-config` 把 Stratix MCP 接回来 ⇒ **主权限层反而更完整**。

---

## 3. 三路对比

> 维度按派单要求：**复用 / 缓存收益**、**审计与安全**、**实现成本**、**运维复杂度**（另加一列"可回退性"）。

### 3.1 路 1：维持现状（openclaw 嵌入式 exec，登记 + 日志）

**做法**：不动代码，继续让 reuse / fork 走冷启动形态；只把对外表述改对（`STRATIX_SESSION_REUSE=1` 当前无实际复用）。

| 维度 | 评估 |
| --- | --- |
| 复用 / 缓存收益 | **0**（缓存命中恒为 0；E14 合同目标未达）。E14 的登记 / 决策 / fork 重置仍在跑，是**机制在转、能力未达** |
| 审计与安全 | 最强的一档：42 项 deny 清单 + exec 形态的 agent 循环完全在 bwrap 里 + 无 MCP 原生工具面 ⇒ 攻击面最窄 |
| 实现成本 | **≈ 0**（只改文档 / SPEC 表述） |
| 运维复杂度 | 最低（一个通道、一套信封形状、一套限流口径） |
| 可回退性 | — |
| 代价 | E14 的合同目标继续挂着（已被裁决「另立项」＝ 本报告）；worker 仍**拿不到 Stratix MCP 原生工具**（Q4 缺口原样留着） |

#### 3.1.1（重要）路 1 里的一条**最小补缺**：把开工 prompt 的 MCP 协议改成脚本口径

现状：开工 prompt 写「先调 `stratix_task_claim`（wake_ticket 用上面的密钥、claim:true）」，但 openclaw 侧**没有** Stratix MCP server 配置 ⇒ worker 无从"调"起。

**最小修法**：prompt 改成给绝对路径的客户端调用，例如
`python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_claim '{"wake_ticket":"<票密钥>","claim":true}'`（脚本是纯 JSON-RPC POST 客户端，`STRATIX_MCP_URL` 缺省 `http://127.0.0.1:7724/mcp`，与 §2.5 实测的端点一致；§2.5 已实测该端点无 Authorization 头可通）。

- 成本：**prompt 文本 + 脚本可达性**（脚本在 `~/.openclaw/workspace/scripts/`，只读根下**可读**；需确认沙箱内 `python3` 在 PATH、`urllib` 可用）；
- 收益：**当轮就把认领协议打通**，不需要换通道；
- 代价：票密钥会出现在 worker 的命令行 / shell 历史面 ⇒ 需复核（prompt 里本来就有密钥，但进了 argv 就是另一回事）；且这是"用 curl 式客户端代替原生工具"，不是 Stratix 的目标形态。

⇒ **无论最终走哪条路，这条补缺都值得单独评估**（它决定"CC 直连的 P2 判据"是否真的必需）。

### 3.2 路 2：CC 直连（引擎 spawn `claude -p`，绕开 openclaw）

**做法**：wake adapter 增加第二个通道分支，能力键通道段为 `claude-code` 时改拼 `claude -p …`。

| 维度 | 评估 |
| --- | --- |
| 复用 / 缓存收益 | **能力上真有了**：`--session-id`（自选 uuid）/`--resume`/`--fork-session` 三件齐 ⇒ E14 的 cold / reuse / fork **第一次能落到 spawn 形态上**（今天只有日志）。但**省多少 token 取决于上游前缀缓存 —— 未取证**；若不缓存，续接比冷启动**更贵**（历史全量重发）。另：跨 worktree 续接存疑（§2.4 第 2 条）⇒ **池级跨任务复用可能仍不可用**，只剩"同任务返修轮 / 链 continue"能用 |
| 审计与安全 | **中性偏正**：沙箱不变（同一构造器）、Stratix scope guard 不变（甚至因原生 MCP 而更完整）；**掉的**是 openclaw 的 42 项 deny（要用 CC `permissions.deny` 近似重写，且是提示层）；**新增**两条实打实的风险：①**凭据面**（默认吃 owner 个人 token 与端点，§2.6）；②**可读面**（只读根让整个 `$HOME` 可读，CC 的 `Read`/Bash 让它更顺手；建议 bwrap 侧用 `--tmpfs` 遮蔽 `~/.ssh` / `~/.openclaw/credentials` / `~/.claude` 等） |
| 实现成本 | **中偏大**（M–L，跨多个切片）。清单见 §5.3 |
| 运维复杂度 | **上升**：第二个通道 ⇒ 两套 argv 拼法、两套输出解析（exec 信封 vs stream-json）、两套 session 提取、两套 usage 抽取、两套限流口径（`claude-code` 与 `mcode` 共用 MiniMax Token Plan 这条已知耦合，`src/app/services/task-service.ts:510`）、**外加一个新的运行时依赖**（CC 端点：owner 的 MiniMax 端点 or 本机 new-api `127.0.0.1:3000`） |
| 可回退性 | 好（能力键选通道 ⇒ 关掉该能力记录即回到 openclaw；开关化） |

### 3.3 路 3：混合（按任务类型 / 能力键选通道）

**做法**：能力键本来就是 `<通道>+<模型>`（`src/core/capability/registry.ts` 的 `parseCapabilityKey`），池里不同 runtime 的能力记录本来就混排（`poolChannelsOf`，`src/core/dispatch/pump.ts:528-537`）⇒ **混合的数据面已经在位**，缺的只是 wake adapter 侧把"硬编码只认 openclaw"换成"按通道查 argv 构造器"。

| 维度 | 评估 |
| --- | --- |
| 复用 / 缓存收益 | 与路 2 同（CC 那部分）；但**可以只让"需要连续性"的活走 CC**，其余仍走 openclaw ⇒ 收益按需投放，token 账上更可控 |
| 审计与安全 | 与路 2 相同的问题（凭据面 / 可读面），但**暴露面按池收窄**：只有指定池的 worker 走 CC ⇒ 风险面比"整体切换"小 |
| 实现成本 | 路 2 + 通道选择面（把 `channelOf` 之后的硬编码分支改成构造器注册表 + 每通道的 session / usage 提取器）⇒ **路 2 的成本 + 约 1/4** |
| 运维复杂度 | 路 2 的复杂度 + "哪个池走哪条路"的运维决策面（配置项 + 文档 + 排障路径） |
| 可回退性 | **最好**（按池 / 按能力键退回 openclaw，不需要回滚发布） |
| 选路判据（建议） | · **要会话连续性**（链 continue / 返修轮 / 同任务多轮）⇒ CC（唯一有可控 `--session-id` + `--resume` 的通道）<br>· **要多模型 fallback 链**（openclaw 侧 `agents.defaults.models` 有 fallback 链，CC 直连只有单 `--model`）⇒ openclaw exec<br>· **弱模型长跑 / 成本敏感** ⇒ openclaw（现有熔断与额度口径都在那儿）<br>· **要原生 MCP 工具面** ⇒ CC（openclaw 侧本机没配 MCP server） |

### 3.4 三路速览

| | 路 1 现状 | 路 2 CC 直连 | 路 3 混合 |
| --- | --- | --- | --- |
| E14 合同目标（真复用） | ❌ 零达成 | ⚠️ 能力具备，**收益未取证** | ⚠️ 同左，按池投放 |
| 缓存收益 | 0 | **未取证**（P3 生死线） | 未取证，但可按池限量投放 |
| 认领协议通路（Q4） | ❌ 无原生工具（脚本可补） | ✅ 原生 MCP（待验） | ✅ 同左 |
| 沙箱 / 进程隔离 | ✅ 不变 | ✅ 不变 | ✅ 不变 |
| 主权限层（scope guard） | ✅ | ✅ | ✅ |
| 工具面收窄 | ✅ 42 项 deny | ⚠️ 需用 CC deny 规则重写 | ⚠️ 同左，按池 |
| 凭据面 | ⚠️ 宿主 env 泄漏（既有） | ❌ **新增高风险**（默认吃 owner 个人 token） | ❌ 同左（按池收窄） |
| 实现成本 | ≈ 0 | M–L | M–L + ¼ |
| 运维复杂度 | 低 | 中高 | 中高 + 选路决策面 |
| 建议 | **保留为缺省回退**，但须改对外表述 | **不做整体替换**；仅在探针判据成立后、按池试点 | **推荐的落地形态**（条件：探针判据成立） |

---

## 4. 风险清单（按"会不会真出事"排序）

**R1（高，凭据面）**：CC 默认加载 `~/.claude/settings.json` ⇒ worker 默认用 owner 个人端点与个人 token（`sk-cp-…`）。后果不止是账单：**owner 的真实模型额度被 worker 消耗**，且 Stratix 侧的 usage 账（`ANTHROPIC_MODEL=glm-5.4` 口径）与实际模型对不上（账实不符）。
缓解：`--setting-sources` 排除 user + 显式 `--settings`（cc-glm-settings.json 形态）/ 子进程 env 注入端点与 token；token **不进 argv、不进日志、不进事件**（与票密钥同纪律）；`--bare` 可进一步掐掉 keychain 与插件面（需实测）。

**R2（高，沙箱可写面）**：`~/.claude` 在只读根下不可写 ⇒ `--resume` 直接不成立（转写落不了盘）。
缓解：`CLAUDE_CONFIG_DIR` → `<dataDir>/cc/<taskId>` 并加进沙箱白名单；副作用 = **session 转写落到数据目录**（新增一类落盘物：谁写、怎么清、含不含敏感内容，要定）。

**R3（中，跨 worktree 续接）**：转写按 cwd 派生目录存放 ⇒ 池级跨任务复用可能查不到转写（§2.4）。若成立 ⇒ E14 的**池级**决策语义要重写成"同任务链内续接"，E14 的价值主张随之缩水。

**R4（中，工具面）**：42 项 deny 无等价物；CC 的 `permissions.deny` 是提示层不是能力层。可加 bwrap `--tmpfs` 遮蔽敏感目录，把"只读根 = 整个 HOME 可读"这个既有洞在 CC 面上收一收。

**R5（中，凭据落盘）**：`cc-glm-settings.json` 形态若落进 `<dataDir>`（R2 的副产物）⇒ token 落盘 ⇒ 权限位与清理策略要定。

**R6（中，解析面重做）**：换通道 ⇒ 会话提取（今天的 `SESSION_ID_LINE_RE` 启发式）、usage 抽取（`usage-envelope-scan` 面向 exec 信封；CC 的 usage 在 `result` / `assistant.message.usage`）、限流分类（`isOpenclawRateLimitMessage`）三处都要按 CC 事件重写。**漏一处 ⇒ 静默降级**（今天已经踩过：`sessionId` 取不到就不登记、`approxChars` 从不被读 —— REVIEW5 E14-m2 / m6）。

**R7（中，额度耦合）**：CC 通道与 mcode 共用 MiniMax Token Plan（既有事实）；若 worker 走本机 new-api（`127.0.0.1:3000`）⇒ 是否与 openclaw 的 `newapi/*` 模型共用额度**未取证** ⇒ 熔断器口径要重新划通道。

**R8（低-中，端点可用性）**：CC 直连多了一个运行时依赖（本地 new-api 容器 / 外网 MiniMax 端点）。今天 openclaw 侧也依赖 openclaw 自身与它的 provider ⇒ 不是净增，但故障面多一条。

**R9（低）**：openclaw 侧至今**没有真机跑过 exec 形态**（`docs/AGENT-MATRIX.md:15` 末句「未经真机实测」；真机门禁脚本 `scripts/sac-openclaw-exec-gate.sh` 交父会话跑）。⇒ **路 1 的"稳"有一半是纸面稳**；CC 直连反而可能是**第一个有真机证据的通道**。这一条要写进决策：不要因为"现状没出事"就默认现状更稳。

---

## 5. 立项建议（细化为可执行的三段）

### 5.1 段一：真机探针切片（**现在就该开**；不改生产路径）

范围：新增一个脚本 + 一份报告，**不碰 `wake-adapter.ts`、不碰生产 argv**。在真实沙箱形态下真跑 CC，量三件事 + 一件附带：

| 判据 | 怎么量 | 通过线 |
| --- | --- | --- |
| **P1 可写与续接** | 在 `<dataDir>/cc/<taskId>` 设 `CLAUDE_CONFIG_DIR`，把它加进沙箱可写集（**探针脚本自带的临时白名单，不改生产构造器**）；跑 `claude -p --session-id <uuid> "第一轮"` → `claude -p --resume <uuid> "第二轮，暗号是 X"` | 第二轮**命中**第一轮（暗号能被复述），且转写落在可写目录里 |
| **P2 认领协议可达** | 两条都试：①`--mcp-config`（http 指向 `http://127.0.0.1:7724/mcp`）+ `--strict-mcp-config`；②脚本客户端（`stratix-mcp.py`） | 至少一条能把 `stratix_task_claim` 打通（拿得到 `scope_token`） |
| **P3 缓存 / token** | 同一 prompt，冷启动 vs `--resume` 各跑一轮，比 **input token**（CC `result` 事件的 usage） | 续接的 input token **不高于**冷启动（不高于 = 至多持平；显著高于 ⇒ 上游无前缀缓存 ⇒ **P3 判否**） |
| **P4（附带）跨 cwd 续接** | 在 worktree A 建会话，到 worktree B `--resume` 同 id | 命中 = 池级复用可行；报 `No conversation found with session ID` = 池级复用不可行（只剩同任务链内续接） |

**判据裁决规则**：
- P1 ∧ P2 ∧ P3 成立 ⇒ 进段二（按路 3 混合形态立项）；
- **P3 判否** ⇒ **不做 CC 直连**（省 token 的立项理由不成立）⇒ 走 §3.1.1 的路 1 最小补缺，并把 E14 定位改写成"机制在转、能力未达"；
- P1 或 P2 判否 ⇒ **不做**（通道连"能不能用"都没证）⇒ 只留 §3.1.1；
- P4 判否 ⇒ 段二范围**收窄到"同任务链内续接"**（E16 链层语义），E14 池级决策保留为记账。

探针的成本控制：CC 直连不需要真模型也能验 P1/P2/P4 的一半（转写落盘、`--resume` 的查找范围可用假 id 探），但 **P3 必须真跑**（要用真实 usage）。真跑要走本机端点（`127.0.0.1:3000`）⇒ 一次两次调用即可，**不得起 openclaw agent / 不得开并行 agent**（本机纪律）。

### 5.2 段二：实现切片（**仅在段一判据成立后**）

建议拆三个可独立回滚的切片：

| 切片 | 内容 | 完成判据 |
| --- | --- | --- |
| **S1 通道抽象** | wake adapter 的通道分支从"硬编码 openclaw"改成"按能力键通道段查构造器注册表"；注册表先只有 openclaw 一项 ⇒ **行为逐字节不变** | 现有 wake 用例全绿 + 一条"非 openclaw 通道仍报 `channel_not_supported`"的断言 |
| **S2 CC 打印形态** | 新增 `buildClaudePrintArgs`（纯函数：`-p` / `--output-format stream-json --verbose` / `--permission-mode bypassPermissions` / `--session-id` / `--resume` / `--fork-session` / `--mcp-config` / `--settings` / `--strict-mcp-config`）；新增 CC 侧的会话提取（`system` init 的 `session_id`）与 usage 抽取 | argv 形状快照断言 + 会话提取用例 + usage 抽取用例 |
| **S3 决策接线** | E14/E16 决策 → spawn 形态：`cold` ⇒ `--session-id <新 uuid>`；`reuse` ⇒ `--resume <登记 uuid>`；`fork` ⇒ `--resume <登记 uuid> --fork-session`；会话登记改记"我们自己发的 uuid"（不再解析 stdout） | 三个决策各自的 spawn 断言 + 登记结算用例 |

**S3 的额外约束**（E14 已有教训，直接写进合同）：
- 登记必须是**池 + 并发位**两级（今天是一池一条 ⇒ 池并发 > 1 时两个进程共用一条登记，REVIEW5 E14-m3 已点名，CC 直连接上后是真 bug）；
- `tasksDone` 记的是"本池连续干净完结的 run 数"而不是"会话内任务数"（E14-m2）—— 接真续接前必须改成会话口径，否则 task-cap 判据语义错；
- mid-task（worker 崩在任务中途）必须**弃用**该登记（E14-m4），否则重试会续接一个停在半截的会话。

### 5.3 若做，SPEC 草案要点

> 写给后续接手的实现者，字段级。**不含**具体文件行号以外的新机制。

**① 通道与能力键**
- 通道段 = 能力键的第一个 `+` 之前部分（`parseCapabilityKey`）；`claude-code` 走 CC 直连，`openclaw` 走 exec 形态；其余通道仍 `channel_not_supported`（口径与今天逐字一致）。
- 模型段到 CC `--model` 的映射**必须显式**（能力键里的 `newapi/glm-5.4` 形态与 CC 的 Anthropic 形态不同源）⇒ 映射表放配置，不做字符串猜测。

**② argv 形状（`buildClaudePrintArgs`，纯函数）**
```
claude -p "<prompt>" --output-format stream-json --verbose
       --permission-mode bypassPermissions
       [--model <m>]                    # 角色/能力键绑定了才带
       [--session-id <uuid>]            # cold：新会话（自选 uuid）
       [--resume <uuid>]                # reuse：续接
       [--resume <uuid> --fork-session] # fork：续接但换新 id
       --strict-mcp-config --mcp-config <文件或 JSON>   # Stratix MCP
       [--settings <文件或 JSON>]       # 端点 / 模型 / token 面
```
- `--verbose` **不可省**（`-p` 下缺它 exit 1，`docs/AGENT-MATRIX.md:10` 实测记录）。
- prompt 的传法要定：CC 的 `-p` 接位置参数（今天的 `claude` adapter 就是 `['-p', prompt, ...]`），但**开工 prompt 含票密钥** ⇒ 密钥会进 argv ⇒ 与 openclaw 现状同构（今天 prompt 也在 argv 里），但要在 SPEC 里写明并复核 `/proc/<pid>/cmdline` 的可读面。

**③ 配置面（凭据 / 模型）**
- 端点与 token 由 **service 进程 env 注入**（不落盘、不进 argv），形态对齐 `cc-glm-settings.json` 的 `env` 块：`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL` / `CLAUDE_CODE_MAX_CONTEXT_TOKENS`。
- **必须**同时约束设置来源（`--setting-sources` 排除 user，或显式覆盖）⇒ 否则会吃 owner 个人 token（R1）。
- `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1` 随仓内 claude adapter 既有口径带上（`claude.ts:626-628`）。

**④ 会话与目录**
- `CLAUDE_CONFIG_DIR` = `<dataDir>/cc/<taskId>`（每任务一份，避免跨任务串转写）；该目录加入沙箱可写白名单（R2）。
- 会话 uuid 由引擎生成（`crypto.randomUUID`）⇒ 登记表记的就是 argv 里那个 id，**stdout 侧不再解析会话 id**（今天的 `SESSION_ID_LINE_RE` 启发式退休）。
- 转写落在数据目录 ⇒ 明确保留期与清理口径（可挂 W2 的 workspace 生命周期 / `sac-workspace-gc.mjs` 那条现成脚本）。

**⑤ MCP 面**
- `--mcp-config` 指向 `http://127.0.0.1:<port>/mcp`（§2.5 实测：无 Authorization 头可通、只回 JSON 不回 SSE ⇒ **CC 原生客户端是否接受，待探针 P2 定**）。
- `--strict-mcp-config` 必带 ⇒ 不吃宿主其它 MCP。
- 权限面**不变**：MCP 调用仍过中央 scope guard（票 / `scope_token` / claim epoch / fencing 一字不改）。

**⑥ 与 E14/E16 的关系**
- E14 决策器**不动**（纯模块、判定次序不变）；只换"决策 → spawn 形态"的落地实现。
- `reuse` / `fork` 的语义须与 §2.4 第 2 条对齐：**跨 worktree 续接若不成立**，`reuse` 只在"同任务同 worktree"生效 ⇒ 池级登记的语义要跟着改（登记键从"池"改成"池+任务"或"任务"）⇒ **这是 S3 里最容易被忽略的一条**。

**⑦ 测试项（对着写）**
1. 通道选择：能力键 `openclaw+…` ⇒ argv 逐字节与今天一致；`claude-code+…` ⇒ CC argv 形状；其它通道 ⇒ `channel_not_supported`。
2. 三个决策各自的 argv 断言（cold 带 `--session-id`、reuse 带 `--resume`、fork 带 `--resume` + `--fork-session`）。
3. `--verbose` 在场（钉死"缺它 exit 1"这条坑）。
4. 凭据面：argv 与日志**不含** token / 票密钥（沿用今天"secret 只进 prompt"的纪律，扩到 token）。
5. 沙箱：可写集含 `CLAUDE_CONFIG_DIR`；`--ro-bind / /` 仍在。
6. 退出/异常路径：异常退出抹登记；取不到会话凭证不登记不报错（沿用今天口径）。

**⑧ 门禁**（沿用仓内五条：typecheck ×3 / eslint（只列源文件，测试文件会被 ignorePatterns 判死）/ 定向 jest + arch / 全量 jest `--maxWorkers=4` / `git diff --check`）+ **真机门禁一条**（CC 直连必须真机跑一轮认领闭环，照 B06b 的做法把真机项脚本化进 `scripts/`）。

---

## 6. 不做的话（明确写下来，免得又变成悬案）

若最终判"不做 CC 直连"，需要落三件事（都不是码债）：

1. **改对外表述**：`docs/MCP-SPEC.md:2120`（会话复用段）与 `docs/SAC-SESSION-REUSE.md` 必须写明「`STRATIX_SESSION_REUSE=1` 当前**无实际复用**」（REVIEW5 E14-m7 已点名，今天读的人会以为打开就有复用）。
2. **改 E14 报告的失实陈述**：`reports/sac/E14-cache-dispatch.md:69` 说 tail-growth 重置「已有效果」，但生产输入恒不触发（REVIEW5 E14-m1：`prompt.length` 封顶 4000，比值上限 0.2 < 0.6）⇒ 成本护栏实际只有 task-cap 在起作用。
3. **登记/决策的去向**：保留 fork 重置（task-cap 语义仍有效、且是防 `tasksDone` / `approxChars` 无界增长的护栏），但对外把 E14 定位改写成"**机制在转、能力未达**"，并在 `docs/SAC-SESSION-REUSE.md` §4.1 里把"等通道有续接机制就换成真复用"的触发条件写成可核对的判据（**别再写"通道有真续接机制时"这种没有验收口径的话**）。

---

## 7. 本报告的取证清单（可复核）

| # | 取证 | 方式 | 结果 |
| --- | --- | --- | --- |
| 1 | wake 通道 spawn 形态 | 读 `wake-adapter.ts:511-590`、`openclaw.ts:373-385`、`pid-namespace-command.ts` | exec 形态 + bwrap 只读根 + 最小可写集；通道硬编码只认 openclaw |
| 2 | openclaw exec 无续接旗标 | 读 `reports/sac/E14-cache-dispatch.md` §4/§5 | 上游拒绝 `--session-id` / `--resume`；每轮 `randomUUID()` |
| 3 | 网关形态缺 `--cwd` / `--config-override` | **本次实跑** `openclaw agent --help`（2026.12.1） | 选项表确无这两项；有 `--session-id` / `--local` / `--timeout` |
| 4 | CC 旗标面 | **本次实跑** `claude --version`（2.1.345）、`claude --help` | `--session-id`（须 uuid）/ `--resume` / `--fork-session` / `--mcp-config` / `--strict-mcp-config` / `--settings` / `--setting-sources` / `--permission-mode` / `--bare` / `--output-format` |
| 5 | CC 会话转写位置 | **本次实跑** `ls ~/.claude/projects` | 按 cwd 派生目录 + `<uuid>.jsonl` |
| 6 | CC resume 失败文案 | **本次实跑** `strings` 于 303MB 本机二进制 | 存在 `No conversation found with session ID` / `No conversation found to continue` |
| 7 | Stratix MCP 端点 | **本次实跑** `curl -X POST 127.0.0.1:7724/mcp`（tools/list，无 Authorization 头） | 正常返回工具清单；`GET` ⇒ 405；只回 JSON 不回 SSE |
| 8 | MCP server 是否配在 openclaw | **本次实读** `~/.openclaw/openclaw.json` 顶层键 | **无 `mcpServers`**；`skills.entries.mcporter = {enabled:false}`；exec deny 含 `bundle-mcp` |
| 9 | 凭据面 | **本次实读** `~/.claude/settings.json`（user 级，含个人 token 与 MiniMax 端点）、`~/.openclaw/workspace/tmp/sac/cc-glm-settings.json`（0600，glm-5.4 → 本机 new-api） | 见 §2.6 / R1 |
| 10 | 既有 agent→MCP 通路 | **本次实读** `~/.openclaw/workspace/scripts/stratix-mcp.py` | 纯 JSON-RPC POST 客户端，缺省 `http://127.0.0.1:7724/mcp` |
| 11 | 沙箱可写集 | 读 `pid-namespace-command.ts` + `reports/sac/B06b-sandbox-ro.md` | worktree + `<dataDir>/tmp` + `/tmp` + git 目录；**其余只读** |
| 12 | env 策略 | 读 `task-execution-environment.ts`、`node-process.ts:77` | 凭据随宿主 env 流入子进程（既有行为） |
| 13 | 通道混排的数据面 | 读 `pump.ts:528-537`（`poolChannelsOf`）、`capability/registry.ts`（`parseCapabilityKey`） | 池内本就可混不同 runtime ⇒ 路 3 的选择面已在位 |
| 14 | E14-M1 裁决 | 读 `reports/sac/REVIEW5-wave-a.md:99-110`、`reports/sac/FIX6-r5-majors.md:94` | 已裁决「另立项」＝ 本报告 |

**未取证（必须由探针补）**：P1 沙箱内可写与续接命中；P2 CC 原生 MCP 客户端接受「只回 JSON」的端点；P3 上游前缀缓存是否存在（**立项生死线**）；P4 跨 cwd 续接；**CC 的「设置 env 块」与「子进程 env」的优先级**（R1 的缓解措施依赖它：谁覆盖谁）；以及 —— **CC 直连下的 token 口径**（`CLAUDE_CODE_MAX_CONTEXT_TOKENS` 与 CC auto-compact 的实际行为）。

---

## 8. 一句话给裁决者

**E14-M1 的堵点不在「openclaw 不支持续接」，而在「我们从没量过续接到底省不省钱」。** CC 直连是当前唯一能同时拿到"可控会话 id + 真续接 + 原生 MCP"的通道，值得探；但它的立项理由（省 token）在探针 P3 出来之前**不成立**，且它新增的凭据面风险比它解决的复用问题更急。因此：**开探针，不开实现；探针过了再谈混合落地；探针不过就把 E14 如实写成"能力未达"并结案。**
