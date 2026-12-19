# gemini 通道真机探测报告（probe-only，零代码）

> 任务：`task_1797632955004_10` · 探测日期：2026-12-19 06:3x–06:5x（UTC+8；流内 timestamp 为 UTC）
> 执行者：负暄（Stratix 基础活 worker，openclaw 通道）· 模型标识：`newapi/qwen4-35b-a3b`（运行时自报）
> 方法：全部 `verified` 来自本轮 worktree 内真实调用，原始流逐文件存 `evidence/`（文件名带版本号 0.73.0）；`documented` 仅来自 help 文本。全程未读取/打印任何凭据值；未改任何 src/**、packages/**、scripts/** 代码。
> 机器可读结论见本报告 §4；client error report 归档样例见 `evidence/gemini-0.73.0-17-client-error-report.json`。

## 0. 开工时的位置与分支（照任务要求贴原始输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797632955004_10/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797632955004_10
```

基线核对：`git rev-parse --short origin/master` = `ed303063`，`git log --oneline origin/master..HEAD` 为空（开工时无漂移，HEAD = origin/master = `ed303063`）。运行期未执行 git fetch / pull / merge / rebase。
仓库钉住 node = 23.11.1（`.mise.toml` / `.nvmrc`）；本单验收只有 grep，未涉及 node 运行时命令。gemini 自身运行时为 mise 管理的 `@google/gemini-cli@0.73.0`（见 §1）。

## 1. 版本与安装（verified）

- 命令：`gemini`；PATH 入口 = mise shim `/home/hotjp/.local/share/mise/shims/gemini`（symlink → `/usr/bin/mise`）。
- 实际二进制：`mise which gemini` → `/home/hotjp/.local/share/mise/installs/gemini-cli/latest/node_modules/.bin/gemini`；bundle 路径带版本目录 `.mise/@google+gemini-cli@0.73.0/`。
- `gemini --version` → `0.73.0`，exit 0（evidence 01）。
- **docs/AGENT-COMPAT.md §9「Gemini CLI 本机未安装」已过时**（本单零代码、交付物清单不含 docs，未修，见 §7 偏差 5）。

## 2. 认证状态实测（verified）

本机 gemini **无任何凭据**：
- `~/.gemini/` 只有 `config/skills`、`history/`、`tmp/`、`projects.json`（evidence 03/05/12）；**无 `settings.json`、无 `oauth_credential.json`**。
- exec 环境无 `GEMINI_API_KEY` / `GOOGLE_API*` 变量（`env | grep -icE 'GEMINI|GOOGLE_API'` = 0）。

任何需要认证面的命令都被同一道门拦下，exit **41**：

```
Please set an Auth method in your /home/hotjp/.gemini/settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA
```

41 的语义有 gemini 自带枚举自证（bundle `chunk-BSKXBZLK.js:413982`）：`ExitCodes = { SUCCESS: 0, FATAL_AUTHENTICATION_ERROR: 41, FATAL_INPUT_ERROR: 42, FATAL_CONFIG_ERROR: 52, FATAL_CANCELLATION_ERROR: 130 }`。

**因此「最小真实问答回合的完整流」采不到。原因：本机无 Google 凭据，我不编造、不代申请凭据。** 作为替代，用探测用随机 key（`head -c 32 /dev/urandom` 生成的 64 位 hex，非真实凭据）采到了**错误路径的完整流形状**（§3），这同样是第一手样例。

## 3. 输出流形状与错误帧（全部 verified，逐条带复跑命令）

### 3.1 探测记录

| id | 命令（均在 worktree 内、`< /dev/null` 防 stdin 挂起） | exit | 耗时 ms | 结果摘要 | evidence |
|----|------|------|------|---------|---------|
| 01 | `gemini --version` | 0 | — | stdout `0.73.0` | 01 |
| 02 | `gemini --help` | 0 | — | 全量 help（`-p` headless、`-o text/json/stream-json`、`--list-models`、`--list-sessions`、`-r/--resume`、`--session-id`、`--session-file`、`--acp`、`gemini mcp` 等） | 02 |
| 03 | `ls -la ~/.gemini/` | 0 | — | 无 settings.json / oauth_credential.json | 03 |
| 04 | `mise which gemini` | 0 | — | installs/gemini-cli/latest/... | 04 |
| 05 | `ls ~/.gemini/config ~/.gemini/history` + `cat projects.json` | 0 | — | 仅 config/skills；history 有 cli-smoke/tmp/worktree 三个项目目录 | 05 |
| 06 | `gemini --list-sessions`（无凭据） | **41** | 1222 | stderr 认证错误原文（§2）；stdout 空 | 06 |
| 07 | `gemini --list-models`（无凭据） | 0 | 1136 | **不需要认证**：目录 auto / gemini-2.5-pro / gemini-3.5-flash / gemini-3.1-flash-lite（各 1,048,576 in / 65,536 out） | 07 |
| 08a | `gemini -p '<令牌>' -o text --skip-trust` | **41** | 1366 | stderr 认证错误纯文本；stdout 空 | 08a |
| 08b | 同上 `-o json` | **41** | 1224 | **JSON 错误信封走 stderr**：`{"session_id":"666cea95-…","error":{"type":"Error","message":"…","code":41}}`；stdout 空 | 08b |
| 08c | 同上 `-o stream-json` | **41** | 1203 | stderr 纯文本（同 text）；stdout 空——**认证失败时不发任何 JSONL 事件** | 08c |
| 09 | `ls -laR ~/.gemini/history/` | 0 | — | 各项目目录只有 `.project_root`（内容 = 项目根路径）；无会话文件 | 09 |
| 10 | `ls -la /tmp/cli-smoke` | 0 | — | 12-12 遗留的 aider 探测残留，与 gemini 无关（仅留证） | 10 |
| 11 | `env GEMINI_API_KEY=<含 U+2026 的坏值> gemini -p "hi" -o json` | **1** | 1505 | **未处理 TypeError 崩溃**（§3.3）；json 信封 code=1；**未到网络层** | 11 |
| 12 | `ls -laR ~/.gemini/tmp/` | 0 | — | 与 history 同构；尚无 `chats/` 目录 | 12 |
| 13 | `env GEMINI_API_KEY=<随机64hex> gemini -p "hi" -o json --skip-trust` | **144** | 2096 | **直连打到 Google 成功（无需代理）**：400 `API_KEY_INVALID`；stderr `_ApiError` 全栈 + `[Routing] … failed` + json 信封 code=400；stdout 空 | 13 |
| 14 | 同 13 的 key，`-o stream-json` | **144** | 1883 | **stdout 三条 JSONL 事件**（§3.2）；stderr 仍有全栈 | 14 |
| 15 | `gemini mcp --help` | 0 | — | MCP **客户端**管理面：add / remove / list / enable / disable；无 MCP Server 模式命令 | 15 |
| 16 | `env GEMINI_API_KEY=<随机key> gemini --list-sessions` | 0 | — | stdout `No previous sessions found for this project.`；stderr ENOENT **暴露会话持久化路径约定**（§3.4） | 16 |
| 17 | 归档 client error report | — | — | 结构 `{error:{message,stack}, context:[]}`；凭据关键词扫描（oauth/credential/refresh_token/access_token）0 命中，归档安全 | 17 |

### 3.2 stream-json 事件信封（错误路径实测，evidence 14 stdout 原文）

```jsonl
{"type":"init","timestamp":"2026-12-18T22:44:57.409Z","session_id":"87e872d2-200f-4461-a8a7-f826506819e4","model":"auto"}
{"type":"message","timestamp":"2026-12-18T22:44:57.410Z","role":"user","content":"hi"}
{"type":"result","timestamp":"2026-12-18T22:44:57.978Z","status":"error","error":{"type":"Error","message":"[API Error: API key not valid. Please pass a valid API key.]"},"stats":{"total_tokens":0,…,"models":{"gemini-3.5-flash-lite":{…},"gemini-3.1-pro-preview-customtools":{…}}}}
```

- 事件型 = `init`（含 `session_id` + `model`）→ `message`（用户输入回显）→ `result`（`status` + `error` + `stats`）。
- `stats.models` 里出现的是 **ModelRouter 候选模型**（`gemini-3.5-flash-lite`、`gemini-3.1-pro-preview-customtools`），不是实际应答模型——路由分类调用先失败，主回合再失败。
- **成功路径的事件形状采不到**（无有效凭据）；上例是错误路径，`status:"error"`。成功路径预期为 `status` 正常 + assistant 事件，**未验证**。

### 3.3 错误帧分类（对 adapter 最重要的一节）

| 场景 | stdout | stderr | exit |
|------|--------|--------|------|
| 无凭据 + `-o text` / `-o stream-json` | 空 | 认证错误**纯文本** | 41 |
| 无凭据 + `-o json` | 空 | **JSON 信封**（session_id + error.code=41） | 41 |
| key 含非 ASCII（U+2026） | 空 | TypeError 全栈 + `[Routing] … failed` + json 信封 code=1 | 1 |
| key 为坏 ASCII（打到 Google） | 空（json 模式）/ JSONL 事件（stream-json 模式） | `_ApiError` 400 全栈 + `[Routing] … failed` + json 信封 code=400 | **144** |

要点：
1. **json 模式的错误信封走 stderr，不走 stdout**（08b/13 实测 stdout 均空）——adapter 解析失败路径必须读 stderr。
2. **stream-json 在「无凭据」时不发任何事件**（08c）；**有 key 但被拒时发完整三事件**（14）——即「认证门」在事件流初始化之前，「API 拒绝」在事件流之内。两个失败面不同层。
3. **非 ASCII key 直接崩溃**（11）：`TypeError: Cannot convert argument to a ByteString … character at index 5 has a value of 8230`，栈顶 `NodeAuth.addKeyHeader` → undici `_Headers.append`，**未发到网络**。adapter 传 key 前必须做 ASCII 校验。
4. **exit 144 不在 gemini 自带 ExitCodes 枚举里**（枚举只有 0/41/42/52/130），bundle 内未定位到来源；两次坏 key 探测（13/14）均稳定 144。如实记录，adapter 判定失败应以「非零 exit + 错误信封」为准，不要钉具体码。
5. 每次 headless 运行实际发生 **两次 API 调用**：ModelRouter 路由分类（`generateJson`，失败打 `[Routing] NumericalClassifierStrategy failed: …` 但**不中止**）+ 主回合（`sendMessageStream`）。各自失败都写一份 client error report。

### 3.4 会话恢复线索（help + 实测交叉）

- help（documented）：`-r/--resume "latest"|<id>|<index>`、`--session-id <UUID>`（指定新会话 id）、`--session-file <json>`（从文件载入会话）、`--list-sessions`、`--delete-session <index>`。
- 实测（verified）：
  - `init` / `result` 信封**总带 `session_id`**（14 的 init id `87e872d2-…`）。
  - `--list-sessions`（带 key）stderr 的 ENOENT 暴露了持久化路径约定：`~/.gemini/tmp/<项目键>/chats/session-<日期>-<sessionId>.jsonl`（16 原文：`/home/hotjp/.gemini/tmp/worktree/chats/session-2026-12-18T22-44-87e872d2.jsonl`，其中 sessionId 正是 14 的 init `session_id`）——**失败回合也登记了会话记录引用，但 JSONL 未落盘**（ENOENT）。
  - 项目键 = 项目目录名的 sanitised 形式（`history/worktree`、`history/cli-smoke`；`.project_root` 文件内容 = 项目根绝对路径，09/12 实测）。
- **真实 resume 往返未验证**（需要一次成功的会话；无凭据采不到）。

### 3.5 其它实测事实

- **网络**：`generativelanguage.googleapis.com` 从本机**直连可达，无需代理**（13 在 exec 无 proxy 变量的环境下 2 秒内拿到 Google 400 响应）。
- **`--list-models` 不需要认证**（07，exit 0）——可作 adapter 的存活/目录探测命令。
- **MCP 面是客户端**（15）：`gemini mcp add/remove/list/enable/disable`；help 全量里**没有** MCP Server 模式命令；另有 `--acp`（Agent Client Protocol）旗标。AGENT-COMPAT §9「未确认 MCP Server」在 0.73.0 help 面上仍无 Server 模式证据。
- **无最终答案 JSON Schema 旗标**（02 help 全量核对）：`-o` 只有 `text/json/stream-json` 三选，没有 `--output-schema`/`--json-schema` 一类；「未见最终答案 JSON Schema」的旧结论在 0.73.0 仍成立。`-o json` 的信封是唯一结构化出口。
- **client error report 落盘位置 = `$TMPDIR`**（bundle `reportError(…, reportingDir = os.tmpdir())`，`chunk-ZNXJHYID.js:330697-330700`），文件名 `gemini-client-error-<type>-<UTC时间戳>.json`，结构 `{error:{message,stack}, context:[]}`（17）。本机 exec 环境 `TMPDIR=/home/hotjp/.openclaw/workspace/.openclaw/tmp`（OpenClaw 所设），探测共产生 6 份（每份坏 key 探测 2 份：路由 + 主回合），路径清单：
  - `…/gemini-client-error-generateJson-api-2026-12-18T22-39-09-127Z.json`（11）
  - `…/gemini-client-error-Turn.run-sendMessageStream-2026-12-18T22-39-09-155Z.json`（11）
  - `…/gemini-client-error-generateJson-api-2026-12-18T22-43-04-117Z.json`（13，已归档为 evidence 17）
  - `…/gemini-client-error-Turn.run-sendMessageStream-2026-12-18T22-43-04-334Z.json`（13）
  - `…/gemini-client-error-generateJson-api-2026-12-18T22-44-57-750Z.json`（14）
  - `…/gemini-client-error-Turn.run-sendMessageStream-2026-12-18T22-44-57-975Z.json`（14）

## 4. 对 Stratix adapter 的可行性初步结论

1. **可接，基础形状已备**：stream-json 事件信封（init/message/result）错误路径已实测完整；adapter 可按 `type` 分派、按 `result.status` 判成败。成功路径事件形状待凭据补齐后补采。
2. **失败面必须双通道读**：json 模式错误信封在 stderr；stream-json 模式错误在 `result` 事件 + stderr 全栈并存；无凭据时 stream-json stdout 全空。只读 stdout 会把「认证门失败」误判为「空回复」。
3. **schema 支持弱**：无最终答案 JSON Schema；结构化只有 `-o json` 信封。若 Stratix 要 schema 校验，得在 adapter 侧自校（同 Kimi 的处境）。
4. **会话恢复有线索、未闭环**：`-r/--resume`、`--session-id`、`--session-file`、JSONL 路径约定、信封 session_id 都齐了；真实 resume 往返要等凭据。
5. **前置条件**：需要 owner 提供 `GEMINI_API_KEY`（或走 settings.json OAuth）。网络直连可达，不需要代理。
6. **健壮性钉子**：key 传参前做 ASCII 校验（非 ASCII 直接崩溃 exit 1）；失败判定用「非零 exit + 信封」，不钉 144 这类未解释码；`--list-models` 可作无凭据存活探测。
7. **建议后续刀**：凭据补齐后跑一发「成功路径采集刀」（最小问答回合完整流 + resume 往返 + `--list-sessions` 实会话），采到再写 adapter——与 AGENT-COMPAT.md「先采真实 stream-json 样例再写 Adapter」的既定顺序一致。

## 5. 复跑命令（每节结论对应）

```bash
cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797632955004_10/worktree
gemini --version                                   # §1
gemini --help                                      # §3.5 schema/MCP/会话旗标
ls -la ~/.gemini/                                  # §2 无凭据
gemini --list-sessions                             # §2/§3.4 exit 41
gemini --list-models                               # §3.5 无凭据可列目录
gemini -p "hi" -o text  --skip-trust < /dev/null   # §3.1-08a
gemini -p "hi" -o json  --skip-trust < /dev/null   # §3.1-08b（信封在 stderr）
gemini -p "hi" -o stream-json --skip-trust < /dev/null   # §3.1-08c（stdout 空）
K=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')   # 探测用随机 key（非真实凭据）
env GEMINI_API_KEY="$K" gemini -p "hi" -o json        --skip-trust < /dev/null   # §3.1-13（400/exit 144）
env GEMINI_API_KEY="$K" gemini -p "hi" -o stream-json --skip-trust < /dev/null   # §3.1-14/§3.2（三事件）
env GEMINI_API_KEY="$K" gemini --list-sessions        # §3.4（ENOENT 暴露 JSONL 路径）
gemini mcp --help                                  # §3.5 MCP 客户端面
printenv TMPDIR                                    # §3.5 错误报告目录来源
```

## 6. 证据文件约定

- `evidence/gemini-0.73.0-NN-*` 为原始流逐文件落盘（stdout/stderr 分开；03/04/05/09/10/12 为单流合并捕获）。
- 文件**末尾**的 `EXIT=<code>` / `elapsed_ms=<n>` 行是采集 harness 追加的注记，不是 gemini 输出；原始流本体未做任何修改。
- 13/14 另有 `.meta.txt`（key 长度与耗时）；17 为 client error report 归档（凭据关键词扫描 0 命中后才归档；探测 key 为随机生成、非真实凭据）。
- 探测 11 的 key 值含 U+2026（`…`，字符码 8230）——这是采集通道对 key 字面量脱敏造成的意外，崩溃行为本身真实可复现（任何非 ASCII key 都会触发，§3.3-3）。

## 7. 偏差（原条款 → 做法 → 理由，留父会话裁决）

1. **目录名**：合同写 `reports/agent-compat/task-<你的taskId>/`；字面代入得 `task-task_1797632955004_10`（前缀冗余）。改用 taskId 原样 `task_1797632955004_10/`，与 `reports/weak-model/` 近期惯例（`task_<id>.md`）一致。
2. **报告文件名**：合同写 `README.md`；先例 `task-217-01/` 用 `report.md`。按合同用 `README.md`。
3. **探测 11 首跑失败**：首跑命令的 key 字面量被采集通道脱敏破坏（`env: "-p": 没有那个文件或目录`，exit 127），重试改用变量拼接；重试的 key 也被脱敏成含 U+2026 的值，意外采到真实的非 ASCII 崩溃样例。首跑的 127 输出被重试覆盖、未保留（本条为唯一记录）。
4. **exit 144 未溯源**：不在 gemini `ExitCodes` 枚举（0/41/42/52/130），bundle grep 未定位来源；如实记录观测值，不猜语义。
5. **docs/AGENT-COMPAT.md §9 过时未修**：「Gemini CLI 本机未安装」与实测（0.73.0 已装可跑）不符。本单零代码、交付物清单只有 reports/**，未越界改 docs；建议父会话派文档更新刀。
6. **$TMPDIR 的 6 份 gemini client error report 未删**：gemini 自写的诊断文件（非我对 worktree 的改动），路径已列 §3.5；属临时目录，留给环境自清或父会话处置。

## 8. 纪律

- 未 push、未开 PR、未 merge、未写主检出；改动仅 `reports/agent-compat/task_1797632955004_10/**` 与 `reports/weak-model/task_1797632955004_10.md`（零代码：src/**、packages/**、scripts/** 未碰）。
- 单 commit 交付，message 含任务号。
- 结局工具：推式派单（通道执行环），`stratix_task_complete` 一类结局面未挂载本通道、本轮未调用；**交付 = 本回合可见回复 + 退出码 0**。
- 耗时口径：以 Stratix 时间戳为准（不自报起止）；探测级耗时为命令级 `date +%s%3N` 差值实测（§3.1 表）。
- 一次通过率 / 返修轮数：待父会话复核（本轮为首次提交）。

## 9. 证据文件修正记录

- `evidence/gemini-0.73.0-07-list-models.stdout.txt`：`git diff --cached --check` 报 `new blank line at EOF`（第 15 行）。为过提交门禁，**只移除文件末尾的空行**，内容本体逐字节未动；原文件 sha256 = `648466e67b45a7d26ea3cdf6aecdf0c2672f9e538a738e5dd6a29d317ab0ef1b`（修正前后 diff 仅删末尾空行）。这是全部证据文件中唯一的修正，其余原样。

## 9. 证据文件修正记录

- `evidence/gemini-0.73.0-07-list-models.stdout.txt`：`git diff --cached --check` 报 `new blank line at EOF`（第 15 行）。为过提交门禁，**只移除文件末尾的空行**，内容本体逐字节未动；原文件 sha256 = `648466e67b45a7d26ea3cdf6aecdf0c2672f9e538a738e5dd6a29d317ab0ef1b`（修正前后 diff 仅删末尾空行）。这是全部证据文件中唯一的修正，其余原样。
