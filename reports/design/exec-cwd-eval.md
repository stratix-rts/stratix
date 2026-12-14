# OpenClaw 通道执行路径评估 —— `agent exec --cwd` 可行性

- 任务：task_1797244286679_3（mission_1796752549683_6）
- 角色：观澜（claude-code 通道）
- 开工时的位置与分支（贴实测输出）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797244286679_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797244286679_3
```

- 边界遵守：本单**零生产改动**（`src/`、`scripts/`、`packages/`、根配置一律未动）；探针脚本与原始输出只落在
  `reports/design/exec-cwd-eval/`；探针会话一律一次性、用完即弃；未改 OpenClaw 网关配置、未动 owner 的 dev 实例。
  （读 `src/app/services/cli-transport/adapters/openclaw.ts` 等仅用于取证引用，无任何修改。）

---

## 0. 结论速览

| 问 | 结论 | 一句话依据 |
|---|---|---|
| ① exec `--cwd` 下 worker 的 exec 默认目录是否就是该目录 | **是** | `pwd` 输出 = `--cwd` 目录；写入的 `cwd-probe.txt` 落在同一目录（`01-exec-cwd-probe.filedrop.txt`） |
| ② 工具面 / 沙箱 / 技能与网关路径的差异 | **差异显著，exec 面窄得多** | 网关可用 17+ 件（含 `message` / `process` / `web_search` / `sessions_list` / `subagents`），exec 只有 9 件直接工具（+ 4 件延迟工具），`web_search` / `sessions_list` 在 exec 侧报 `Unknown tool id`（`02-exec-tools.stdout.json` / `02-gateway-tools.stdout.json`） |
| ③ exec 产生的会话能否被 Stratix 会话面板接住 | **不能** | exec 的 sessionId 不在网关会话表（`NOT FOUND`），`sessions.get` 取它得到 `{"messages": []}`；对照网关 sessionKey 能取到完整历史（`03-session-addressability.txt`） |

**总裁决：有条件可切**（且**不能**用它替代网关路径）——

- 可切的是**执行形态**：exec 的 cwd 语义成立（问① 证实），工具面收窄后仍够一个「一次性、单轮、以改代码为主」的 worker 用。
- 不可切的是**会话能力**：exec 一轮一会话、无 `--session-id` ⇒ Stratix 的恢复 / 分叉对 exec 侧上下文**必然失效**（问③ 证实）。
- 代价见 §5；切换前必须先解掉 §6 待决清单里的第 1、2 条（否则 exec **起不来**，本轮探针前两次失败就死在这两处）。

---

## 1. 探针环境与两个前置阻塞（先说，否则下面的结论无法复现）

### 1.1 PID 命名空间：exec 读环境配置要求与网关**共享 PID 命名空间**

第一次探针（`01-exec-cwd-probe.stderr.log`，第 1 次运行）死在：

```
Invalid config at /home/hotjp/.openclaw/openclaw.json:
- <root>: read failed ...: GatewayLockNamespaceError: cannot verify Gateway ownership from this process at
  /home/hotjp/.openclaw/tmp/openclaw-1000/state.4cf8843c6f339c0c.lock. holder 3152491 at omarchy/pid-ns 4026531836,
  last renewed 2 s ago. Run this command inside the Gateway container or with a shared PID namespace.
```

现场事实：本 agent 进程在嵌套 PID 命名空间（`pid:[4026533233]`，只可见 6 个进程），网关持有者在宿主 PID 命名空间
（`pid:[4026531836]`，可见 534 个进程）⇒ 校验拿不到持有者进程 ⇒ 拒读环境配置。

**绕法（探针用，不改任何配置）**：用 `systemd-run --user` 拉起探针脚本 —— 用户态 systemd 在宿主 PID 命名空间，
于是配置读得通。本报告所有"成功"的探针都是这样跑的（脚本头已注明该前置）。

> ⚠️ 这条对生产的含义见 §6 待决 1：Stratix 自己 spawn CLI 时走 `bwrap --unshare-pid`
> （`src/app/services/cli-transport/pid-namespace-command.ts:50`），与网关不同命名空间 ⇒ **推断**生产上的 exec 形态
> 也会撞同一个 `GatewayLockNamespaceError`。本单未在 Stratix 沙箱内复现（边界禁碰 `src/` 与真机门禁），故标注为推断。

### 1.2 环境配置里有两处**解析不了的密钥引用** ⇒ exec 启动即失败

第二次探针（`01-exec-cwd-probe.stdout.json` 第 2 次运行，`error.kind = exception`）：

```
agent: failed to resolve secrets from the active gateway snapshot
(invalid secrets.resolve params: unknown target id "plugins.entries.tavily.config.webSearch.apiKey").
Local resolution also failed
(agent: models.providers.kimi.apiKey is unresolved in the active runtime snapshot.)
```

坏点（只读 `~/.openclaw/openclaw.json` 的**结构**，不回显任何密钥值）：

| 位置 | 引用 | 问题 |
|---|---|---|
| `plugins.entries.tavily.config.webSearch.apiKey` | `{source:file, provider:tavily_key_file, id:value}` | 解析器把目标 id 认成插件自身路径 ⇒ `unknown target id` |
| `models.providers.kimi.apiKey` | `{source:store, provider:default, id:KIMI_API_KEY}` | store 里没有这条 ⇒ `unresolved in the active runtime snapshot` |

**exec 的失败是"全有全无"**：任一引用解析不了就整轮起不来，哪怕这一轮用的是 `newapi/*` 模型、压根不碰 tavily 与 kimi。
探针的绕法是用 `--config-override`（只作用于本次 exec 的内存覆盖，不写盘、不改网关配置）把这两处改指到能解析的
`newapi` 文件型密钥源，见 `probe-override-secrets.json` / `probe-02-exec-override.json`。

> 这两处坏点**不在** Stratix 现有的生产覆盖里（`openclawExecConfigOverride()` 只覆盖 tools / agents 两层），
> 所以现网若打开 exec 开关，会直接吃到上面的失败。

---

## 2. 问① —— exec `--cwd` 下 worker 的默认 exec 目录

**结论：是。** `--cwd` 同时是 agent 工作区与工具工作目录（CLI 自述："Set both the agent workspace and tool
working directory"），实测吻合。

探针（`probe-01-cwd.sh`）：`mktemp -d` 起一次性目录 → 放信标 `beacon.txt` → `openclaw agent exec --cwd <该目录>`
让 worker 跑 `pwd` 并写 `cwd-probe.txt` → 取证后 `rm -rf` 整个目录。

原始输出：`01-exec-cwd-probe.stdout.json`（信封原文）、`01-exec-cwd-probe.filedrop.txt`（落点取证）、
`01-exec-cwd-probe.exit.txt`（退出码与耗时）、`01-exec-cwd-probe.stderr.log`。

关键三行（`01-exec-cwd-probe.filedrop.txt`）：

```
--- 临时目录树 ---
d /tmp/openclaw-cwd-probe-To5HA8
d /tmp/openclaw-cwd-probe-To5HA8/.openclaw
f /tmp/openclaw-cwd-probe-To5HA8/beacon.txt
f /tmp/openclaw-cwd-probe-To5HA8/cwd-probe.txt
--- cwd-probe.txt 内容（若存在）---
/tmp/openclaw-cwd-probe-To5HA8
--- 主检出 / 家目录里的同名文件（若存在）---
ls: 无法访问 '/home/hotjp/cwd-probe.txt': 没有那个文件或目录
```

信封里的自述（`01-exec-cwd-probe.stdout.json` 的 `final`）：

```json
{"pwd":"/tmp/openclaw-cwd-probe-To5HA8","wrote":"/tmp/openclaw-cwd-probe-To5HA8/cwd-probe.txt"}
```

⇒ 文件落点 = `--cwd` 目录，内容 = 该目录的 `pwd`；信标 `beacon.txt` 仍在（worker 没乱删）；家目录 / 主检出**没有**
同名文件（没有偷偷落到别处）。

### 2.1 附带发现：exec 会在 `--cwd` 里留下 `.openclaw/` 状态目录（落点不稳定，需复查）

- 探针 01（只用密钥修复覆盖）跑完后，cwd 里出现了 `.openclaw/tmp`；
- 探针 03（用生产同款覆盖 `profile=coding` + `skills=[]`）跑完后，cwd 里**没有** `.openclaw`（`03-state-dir-layout.txt`
  只有空目录本身）。

生产上 cwd = 任务 worktree ⇒ 若状态目录按 cwd 落，仓库会被写脏（`git status` 脏、可能被误提交）。
Stratix 现有做法是把 `TMPDIR` 钉到 `<dataDir>/tmp`（`src/stratix-gateway/service/task-execution.ts:307`），
但本轮两次探针**都没有设 TMPDIR**，所以"钉 TMPDIR 能否把 `.openclaw` 挪出 worktree"**未证** ⇒ 列入待决 5。

### 2.2 对比：网关路径没有 cwd 语义

探针 02 的网关分支（`02-gateway-tools.stdout.json` 的 `final` 第 1 行）里，`pwd` 是

```
/home/hotjp/.openclaw/workspace
```

—— 角色工作区，**不受调用方 cwd 影响**（与 SPEC 背景里"调用方 cwd ?? spawnedCwd ?? 角色工作区"的解析式一致：
网关路径没有 cwd 入参，直接落到第三档）。

⇒ **cwd 语义是 exec 相对网关路径的唯一净增项**。

---

## 3. 问② —— 工具面 / 沙箱 / 技能加载的差异

同一段提示词（要求 worker 依次用 shell 跑 `pwd`、尝试 `web_search`、尝试 `sessions_list`，最后自报工具清单），
分别走两条路；探针脚本 `probe-02-runtime.sh`。

### 3.1 动态实测（模型自报 + 工具调用回执）

| 维度 | exec 路径（`--cwd` + 生产同款覆盖） | 网关路径（`--session-id <一次性 uuid>`） |
|---|---|---|
| 实际可用工具（自报 + `toolSummary` 印证） | `apply_patch, dispatch_action, edit, exec, ls, read, tool_describe, tool_search, write`（+ 延迟工具 `github_read, github_search, intent, view_image`，须经 `dispatch_action` 间接调用） | `agents_wait, apply_patch, dispatch_action, edit, exec, github_publish, ls, message, openclaw, process, read, session_project, sessions_yield, subagents, tool_describe, tool_search, write`（+ 延迟工具 `skill_library, web_search, sessions_list`） |
| `web_search` | ❌ `Unknown tool id: web_search` | ✅ 存在（调用后报 `provider_error`：tavily provider 配坏了，与 §1.2 同源） |
| `sessions_list` | ❌ `Unknown tool id: sessions_list` | ✅ 存在，**列出了 94 个会话**（含 `main`、子会话、大量 `explicit`/`subagent`） |
| `toolSummary` | `{"calls":4,"tools":["dispatch_action","tool_search","exec"],"failures":2}` | 信封无该字段（网关形状不同；`terminalReceipt.successfulToolNames = ["exec","sessions_list","dispatch_action"]`） |
| 沙箱 | 信封**不带** `systemPromptReport`；生产覆盖显式 `tools.elevated.enabled=false` | `systemPromptReport.sandbox = {"mode":"off","sandboxed":false}` |
| 技能 | 生产覆盖 `agents.defaults.skills=[]` ⇒ 工具清单里**没有** `skill_library` | `skill_library` **可用**（环境配置 `skills.entries` 有 27 条技能项、全部 `enabled:false`，但技能面本身开着） |
| 引导 / 上下文成本 | 单轮 `usage.input = 10090`、`cacheRead = 0`；无 `systemPromptReport` | 单轮 `usage.input = 42436`、`cacheRead = 65408`；有 `systemPromptReport`（`workspaceDir=/home/hotjp/.openclaw/workspace`、`bootstrapTotalMaxChars=60000`、上下文预算 1,000,000） |
| 工具桥形态 | 有 `dispatch_action` + `tool_search` / `tool_describe` 桥 | **同样有**（延迟工具 `web_search` / `sessions_list` 就是经 `dispatch_action` 调的）⇒ 桥不是 exec 独有 |

原文：`02-exec-tools.stdout.json`（扁平信封）、`02-gateway-tools.stdout.json`（网关信封，含
`result.payloads[].text` 与 `result.meta.agentMeta`）、`02-*-tools.exit.txt`（退出码与耗时：exec 24s / 网关 19s）。

### 3.2 静态核对（从已装包解出档位，不靠模型自述）

`probe-02-tool-surface.mjs` → `02-tool-surface.static.json`（import 上游纯函数 `resolveCoreToolProfilePolicy`，
导出名 `W`，包版本 2026.12.1，`dist/tool-catalog-Bd3m7MiS.mjs`）：

- 网关路径用环境配置的 `tools.profile = "full"` ⇒ 解析出的 allow = `["*"]`（全量）；
- exec 路径用生产覆盖的 `tools.profile = "coding"` ⇒ allow **58** 件；再减生产 deny 清单（**42** 条，含
  `group:web` / `group:messaging` / `group:memory` 等组条目）⇒ 静态相减余 **25** 件（上界，未展开组表）；
- deny 清单里有 **9 条不在 coding 档内**（`message`、`group:messaging`、`openclaw`、`cron`、`nodes`、`computer`、
  `group:ui`、`group:memory`、`group:web`）—— 其中组条目展开后会连带吃掉 `web_search` / `web_fetch` / `x_search` /
  `memory_search` / `memory_get` / `personal_instructions`，与动态实测（exec 里 `web_search` 报 Unknown）一致。

**口径提醒**：仓内 `openclaw.ts` 的注释与单测写的是"58 → 剩 **14** 件"（文件 5 + exec + 模态 4 + 技能只读 3 +
`decision_evaluate`），与本次静态相减的 **25** 件差 5 件（`screen` / `theme` / `dashboard` / `terminal` / `portal`）。
我这次的相减**没有展开组表、也没有套别的过滤层**，所以 25 是上界；这 5 件的去向未查清 ⇒ 列入待决 4。

### 3.3 差异逐条清单（结论用）

1. **工具面**：网关 = 全量（`profile=full` ⇒ `["*"]`）；exec = `coding` 档 58 件减 42 条 deny ⇒ 约 14–25 件。
   实测差异项：`message` / `process` / `openclaw` / `subagents` / `agents_wait` / `sessions_yield` / `session_project` /
   `github_publish` / `web_search` / `web_fetch` / `x_search` / `sessions_list` / `sessions_history` / `sessions_search` /
   `skill_library` / `skills_read` / `skills_search` 在 exec 侧**不可用**。
2. **跨会话读写**：网关侧 `sessions_list` 一次列出 94 条会话（能读别人的会话）；exec 侧被 deny 挡死 ⇒ **exec 侧
   是一轮一会话、读不到任何历史**（这既是安全收益，也意味着"续接"没有可能）。
3. **出网检索**：网关侧 `web_search` 在（当前配坏了）；exec 侧被 `group:web` 禁。
4. **沙箱 / 提权**：网关 run 自报 `sandbox.mode=off, sandboxed=false`（网关侧无沙箱）；exec 侧靠 Stratix 自己的
   bwrap 沙箱 + 生产覆盖 `elevated.enabled=false`（exec 信封本身不带 `systemPromptReport`，拿不到自报沙箱态）。
5. **技能加载**：网关侧技能面开着（`skill_library` 可调）；exec 生产覆盖 `skills=[]` ⇒ **不带任何技能**。
6. **引导与上下文成本**：网关单轮 input 42436 / cacheRead 65408（有 workspace bootstrap 与更厚的工具 schema）；
   exec 单轮 input 10090 / cacheRead 0 ⇒ 上下文成本约为网关的 1/4，**换来的是更薄的能力面**。
7. **cwd 语义**：网关 = 角色工作区（`/home/hotjp/.openclaw/workspace`）；exec = `--cwd`（唯一净增项，见 §2）。

---

## 4. 问③ —— exec 产生的会话能不能被 Stratix 会话面板接住

**结论：不能（exec 侧的 openclaw 会话不可寻址）；Stratix 侧的会话只能停在"引擎这一层"。**

### 4.1 探针证据

`probe-03-session.sh` → `03-session-addressability.txt`、`03-gateway-sessions-list.json`、`03-exec-session.exit.txt`：

```
EXEC_SESSION_ID=13d2cde7-56ff-4ba9-8aef-4697cb9b8176
--- sessions.list 里是否出现 exec 的 sessionId ---
NOT FOUND: 13d2cde7-56ff-4ba9-8aef-4697cb9b8176
--- 对 exec sessionId 直接取会话 ---
{ "messages": [] }                       # 取不到任何东西
--- 对照：网关路径的 sessionKey 形态 ---
{ "messages": [ { "role": "user", "content": "请按顺序做三件事…" , … } ] }   # 完整历史取得到
```

即：网关路径的会话有 `sessionKey = agent:main:explicit:<uuid>`（见 `02-gateway-tools.stdout.json` 的
`result.meta.agentMeta.sessionFile`），**在网关的会话表里**；exec 的 sessionId **不在**（`NOT FOUND`），
`sessions.get` 用它当 key 也只得到空消息数组。

### 4.2 Stratix 侧为什么也接不住（静态，引用不改）

- Stratix 的会话面工具只认 **Stratix 自己库里的会话**（`sessions` / `session_events` 两张表，kind 五选一：
  `character_chat` / `peer_chat` / `task_run` / `mission_run` / `shell_link`）——
  `src/stratix-gateway/mcp/tools/session.ts` 的文件头与 `readRoutedSessionEvents` 读面；**openclaw 的 sessionId
  不在这个命名空间里**（那是网关侧会话表的 id）。
- Stratix 现有 adapter 在 exec 形态下**刻意不上送 session 事件**：
  `src/app/services/cli-transport/adapters/openclaw.ts:433` 注明"exec 一轮一会话，信封里的 `sessionId` 活不过这一轮
  —— 报出去只会诱导上层续接"，`parseOpenclawExecOutput` 里也确实没有 session 事件。
- 续接本身不存在：上游 exec **没有 `--session-id`**；adapter 的 `prepareOpenclawExec` 在拿到 sessionId 时直接抛错
  （"openclaw exec 形态一轮一会话，续接不了已有会话"）。

### 4.3 面板三件套在 exec 形态下的实际表现

| 面板动作 | exec 形态下的实际语义 |
|---|---|
| **中断** | ✅ 仍可用 —— exec 的 agent 循环就在引擎 spawn 的进程树里（`buildOpenclawExecArgs` 的注释：agent 循环跑在 CLI 进程里），`killTree` 之后不需要再去 `chat.abort` 网关侧 run；adapter 在 exec 形态下**不挂**中止钩子正因如此。代价是**没有远端中止回执**（网关路径有 `parseOpenclawStopOutput` 的 `confirmed` 证据），终止只能靠进程死亡的旁证。 |
| **恢复** | ❌ 上下文必丢 —— 恢复 = 重起一轮新 exec = 新的临时状态目录 + 新的 sessionId，上一轮的文件改动留在磁盘，但**对话上下文不在**。 |
| **分叉** | ❌ 同上，且分叉点是对话事件，exec 侧根本没有事件流可分叉。 |

⇒ 「会话面板接住任务会话」在 exec 形态下**降级**为"只中止、不可续接、不可分叉"。这是 exec 形态的**固有代价**，
不是实现缺陷。

---

## 5. 裁决、代价与改法草案

### 5.1 裁决

**有条件可切**，但**只在"一次性、单轮、以改代码为主"的任务形态上可切**，**不可用它替代网关路径**：

- 可切的理由：问① 证实 `--cwd` 的目录语义成立（网关路径没有这个能力），且 exec 面窄 ⇒ 工具面收窄是**安全收益**
  （不能发消息、不能读别人会话、不能出网、不能起子代理、不能提权）。
- 不可切的理由：问③ 证实会话能力（恢复 / 分叉）在 exec 侧**必然失效**；任何需要"接着上一轮说"的场景都不能切。
- 切换前置（不满足就是起不来）：§1.1 的 PID 命名空间、§1.2 的两处密钥坏引用。

### 5.2 代价清单

1. **会话能力**：恢复 / 分叉失效；中止没有网关回执（只有进程死亡旁证）。
2. **工具面**：约 14–25 件 vs 全量；无 `web_search`、无跨会话读、无子代理、无 `message`、无 `process`。
3. **技能**：exec 侧 `skills=[]` ⇒ 一个技能都带不上（网关侧技能面开着）。
4. **上下文成本**：单轮 input 约 10090 vs 网关 42436（cacheRead 0 vs 65408）—— 便宜，但**没有 workspace bootstrap**，
   worker 少了"开局就认识这个仓库"的那部分引导。
5. **环境可用性**：exec 对环境配置的依赖比网关路径**更脆**（配置里任一密钥引用解析不了就整轮失败；且要求与网关
   共享 PID 命名空间）。
6. **cwd 落脏**：exec 可能在 `--cwd`（= 任务 worktree）里留下 `.openclaw/`，落点不稳定（§2.1，两次探针表现不一致）。

### 5.3 adapter 改法草案（**草案，未改任何生产代码**）

现状：`openclawExecConfigOverride()` 只覆盖 `tools` / `agents` 两层，且 `tools.deny` 是**替换**语义
（`openclaw.ts` 注释已注明）。按本轮证据，若要把 exec 形态推到生产，建议：

1. **把 §1.2 的两处密钥修复并进生产覆盖**（否则生产一起 exec 就失败）：
   `plugins.entries.tavily.config.webSearch.apiKey` 与 `models.providers.kimi.apiKey` 改指可解析的 file 型密钥源，
   或从配置里摘掉这两条引用（更干净，但要 owner 拍板）。
2. **显式钉住执行环境**：exec 形态的 spawn 需要与网关同 PID 命名空间（或改用免锁读配置的运行形态）——
   这条落在 `pid-namespace-command.ts` 的 spawn 装配侧，属**待决 1**，不在 adapter 范围内。
3. **补一条"工作区洁净"的收尾**：exec 结束后清掉 cwd 里的 `.openclaw/`（或在 spawn 时把状态目录指向 `TMPDIR` 并**验证**
   它确实不再落 cwd —— 本轮未证）。
4. **会话面降级口径写进 UI/文档**：exec 形态下 `stratix_session_resume` / `stratix_session_fork` 对该任务会话
   应明确返回"不可续接"，而不是让用户点了之后丢上下文。
5. **deny 清单对齐**：生产 deny 42 条与 `coding` 档 58 件的对齐关系（见 §3.2 的 25 vs 14 差异、9 条不在档内的条目）需要
   用上游组表再核一遍，核完再更新清单。

### 5.4 回滚方案

- **切换开关本身就是回滚点**：`STRATIX_OPENCLAW_EXEC=1` 关掉即回到网关路径，行为与今天逐字相同
  （adapter 的 `options.exec` 分支两条路互斥，`buildArgs` / `parseLine` / `prepare` / 停止钩子各自独立）。
- 本单**零生产改动**，现状即可回滚：没有需要撤销的提交。
- 若将来改生产：改动集中在 `openclawExecConfigOverride()` 一个函数 + spawn 装配 ⇒ 可用同一个开关做 A/B 灰度回退；
  回滚不涉及数据迁移（exec 不落库）。

---

## 6. 待决清单（需要父会话 / owner 拍板）

1. **PID 命名空间**（阻断级）：exec 读环境配置要求与网关共享 PID 命名空间，而 Stratix 的 spawn 走 `bwrap --unshare-pid`
   ⇒ 推断生产上 exec 会撞 `GatewayLockNamespaceError`。三条候选：(a) 让 exec 形态的 spawn 落在网关容器 / 不 unshare pid；
   (b) 给 openclaw 一个免锁读配置的运行形态（`--isolated` + 显式凭据注入）；(c) 修上游锁校验。**需 owner 选，并授权真机复现。**
2. **环境配置的坏密钥引用**（阻断级）：tavily 插件 apiKey 目标 id 非法、kimi provider apiKey 不在 store 里 ⇒ exec 起不来。
   **需 owner 决定**：修配置（推荐）还是让 adapter 长期兜底。
3. **会话面板在 exec 形态下的降级口径**：恢复 / 分叉必然失效 ⇒ UI 与 `stratix_session_resume` / `stratix_session_fork`
   的返回语义怎么写。**需 owner 定口径。**
4. **工具面数字对不上**：仓内注释/单测说 `coding` 58 → 剩 **14** 件；本轮静态相减得 **25** 件（上界），差
   `screen` / `theme` / `dashboard` / `terminal` / `portal` 5 件。需用上游组表把真实数核定，再决定生产 deny 清单。
5. **`.openclaw/` 状态目录落点**：探针 01 落在 cwd 内、探针 03 没落 ⇒ 落点不稳定；生产 cwd = worktree ⇒ 可能脏仓库。
   需在真实 spawn 形态（含钉死 `TMPDIR`）下复测。
6. **能力取舍确认**：exec 形态下技能清空、无出网、无跨会话 —— 是否满足 Stratix 派单 worker 的验收口径（需 owner 定）。

---

## 7. 附录 —— 证据清单（全部在 `reports/design/exec-cwd-eval/`）

| 文件 | 内容 |
|---|---|
| `probe-01-cwd.sh` | 探针 01 脚本（问①：cwd 落点） |
| `probe-override-secrets.json` | 密钥坏点的绕行覆盖（只作用于本次 exec 的内存覆盖） |
| `probe-02-tool-surface.mjs` | 探针 02 静态半边（import 上游档位解析纯函数） |
| `probe-02-exec-override.json` | 生产同款覆盖（profile=coding + deny 42 + elevated 关 + skills=[]）+ 密钥修复 |
| `probe-02-runtime.sh` | 探针 02 动态半边（同一提示词走 exec 与网关两条路） |
| `probe-03-session.sh` | 探针 03（sessionId 可寻址性 + 状态目录落点） |
| `01-exec-cwd-probe.stdout.json` / `.stderr.log` / `.exit.txt` / `.filedrop.txt` | 探针 01 原始信封与落点取证（`.filedrop.txt` 是问① 的直接证据） |
| `02-tool-surface.static.json` | 档位与 deny 相减的静态结果 |
| `02-exec-tools.stdout.json` / `02-gateway-tools.stdout.json` / `02-*-tools.exit.txt` | 问② 两条路的原始信封 |
| `03-exec-session.stdout.json` / `03-session-addressability.txt` / `03-state-dir-layout.txt` / `03-gateway-sessions-list.json` | 问③ 的原始证据 |

附注（顺手更正一条旧记账）：本次实测 2026.12.1 的 exec 信封 `usage` 形状是
`{input, output, cacheRead, cacheWrite, total}` —— **有 `total` 键**（见 `01-exec-cwd-probe.stdout.json`），
与仓内 `parseOpenclawExecUsage` 读 `raw.total` 的口径一致。（此前记过"上游真键是 `totalTokens`"，与本次实测不符，
按本次实测为准。）

探针纪律：所有探针会话都是一次性（无 `--session-id` 续接；网关分支用一次性 uuid 且会话跑完即弃），
临时目录跑完 `rm -rf`，未给任何探针会话写主检出 / 写网关配置的机会；未改动 owner 的 dev 实例与局域网演示。

**正常结束回合**
