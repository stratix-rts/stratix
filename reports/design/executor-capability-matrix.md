# 执行体能力矩阵：活体问进度·死后会话·能力探活（mission_1798158398532_2）

- 任务号：task_1798163441177_7
- 实测时间：2026-12-25 09:50–10:45（本机 Arch Linux / omarchy，全程只读实测 + 只读源码，未跑产品代码）
- 术语遵循 `/home/hotjp/Work/stratix-autopilot/docs/UBIQUITOUS-LANGUAGE.md`（「探活」「留证」按该表使用）
- 边界：未登录、未付费、未提交任何携带凭据的外部请求；禁 push / PR / merge

---

## 0. 既有底数（产品侧已实现，本草案站在它肩上）

### 0.1 stratix 侧会话存储（实测）

库：`/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite`（只读打开）。

```text
$ sqlite3 -readonly …/stratix.db.sqlite "SELECT kind, COUNT(*) FROM sessions GROUP BY kind"
mission_run|1201
task_run|1668
$ sqlite3 -readonly …/stratix.db.sqlite "SELECT COUNT(*) FROM session_events WHERE type='task_run'"
0
$ sqlite3 -readonly …/stratix.db.sqlite "SELECT COUNT(*) FROM session_events WHERE payload LIKE '%output_tail%'"
0
```

- owner 给的「task_run 约 1661 行」与本库 1668 行同量级（当日口径差 7，说明任务会话一直在新建）。
- **没有 `task_run` 表**：底层是 `sessions`（kind='task_run'）+ `session_events`（event 五类：task_started / step /
  output_tail / completed / failed）。`session_events` 里 task_run 五类事件计 0 条 —— 说明本库的 task 会话
  只起了会话骨架，执行埋点没落到这张库（或埋点走了另一张库）。
- 注意 `/home/hotjp/Work/stratix-autopilot-data/stratix.sqlite` 与 `stratix.db.sqlite` 是**成对双库**：
  前者无 session 表。覆盖率统计必须钉死库路径，否则口径漂移。

### 0.2 cli-transport 已有读口（只读源码，不改动）

`/home/hotjp/Work/stratix-autopilot/src/app/services/cli-transport/` 下已存在：

| 读口文件 | 能力 | 现状 |
|---|---|---|
| `claude-transcript.ts` | ②级死后会话读取 | 已实现：读 `~/.claude/projects/<项目>/<sessionId>.jsonl`，取「本会话、本轮内最近一条 system/api_error 行」 |
| `kimi-session-log.ts` | ②级死后会话定位 | 已实现：从 stdout 两行（`CLI 异常退出：…` / `See log: ~/.kimi-code/logs/kimi-code.log`）定位会话日志 |
| `openclaw-session-events.ts` | ②级死后会话读取 | 已实现：openclaw v2026.12.1 会话已迁 sqlite，读 `~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite` |
| `session-event-liveness.ts` | ②级探活 | 已实现：claude-code 转写 / kimi state.json / openclaw 事件流「最近事件时间」 |
| `liveness-probe.ts` | 探活汇总 | 已实现：三级探活汇总（①进程树 / ②会话事件流 / ③CLI 状态） |
| `cli-status-liveness.ts` | ③级探活 | 已实现：读 `/proc/<pid>/stat`（state≠Z、CPU 时间增量） |

**结论**：三件交付的「死后会话读取 + 探活」两列在产品侧已有读口雏形，本草案主要是①活体旁支提问（canSteer）从无到有，
以及把读口清单升级为可测的接入协议。

### 0.3 stratix_task_steer 现状（只读源码）

task_steer 的实现位置：
`/home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/task.ts` L5118–L5360（导出 `taskSteerTool`，name=`stratix_task_steer`）。

- 三分支：`instruction`（中止当前轮，按新指令再跑一轮：同会话 resume / 重发原合同 restart）/ `allowed_paths+reason`（G2 补授权）/ `timeout_ms+reason`（墙钟延长）。
- 受理面：只对 `running` 且有活跃 driver 的任务；`queued`/收尾任务拒（`task_not_steerable`）。
- **关键边界**：普通追加=「中止+续轮」，**不是无侵入旁支提问**——中止当前轮会打断正在跑的活。

---

## 1. 六执行体实测（每格：①活体旁支提问可行性 ②死后会话读取 ③探活信号，附证据原文）

### 1.1 kimi CLI（@moonshot-ai/kimi-code 2.11.0）

```text
$ /home/hotjp/.local/share/mise/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi --help
  -S, --session [id]            Resume a session…
  -c, --continue                Continue the previous session for the working directory.
  --output-format <format>      Output format for prompt mode. Defaults to text. (choices: "text", "stream-json")
Commands:
  export [options] [sessionId]  Export a session as a ZIP archive.
```

**① 活体旁支提问可行性 = yes（六执行体中最强）**

证据（kimi-code 2.11.0 `dist/main.mjs` 24.7MB bundle 反查）：

```text
$ grep -oE ".{60}SIDE_QUESTION_SYSTEM_REMINDER.{220}" …/kimi-code/dist/main.mjs
BTW_READONLY_TOOLS = new Set(["Read", "Grep", "Glob"])
SIDE_QUESTION_SYSTEM_REMINDER = `
This is a full-blown side-channel conversation with the user. You should answer user questions directly.
IMPORTANT:
- You are a separate, lightweight instance.
- The …`
```

- 内置 `/btw`（`SessionBtwService`）：fork 一个 `labels:{btw:true}` 只读子代理（只 Read/Grep/Glob），
  SIDE_QUESTION_SYSTEM_REMINDER 主轮不中断——fork 出轻实例答侧信道问题，主会话照常干活。
- 事件面：`turn.steer` 是 durable+observable 事件（`turnSteerSchema = { agentId, input, origin, messageId, promptIds }`）。
  bundle 里 `turn.prompt` 的 trigger 枚举 `["normal","notify","continue"]`——**没有 "steer" trigger**，
  steer 走的是独立事件类型。**但 CLI 面没有任何 steer/ask/btw 旗标**（--help 全文无）——
  kimi 的 steer 是**进程内**能力（TUI 的 /btw 命令或 IPC notify 方法），headless 通道目前接不到。
- 判定 **yes**：旁支提问机制在（fork 只读子代理，主轮不中断）；通道级接入面要 adapter 走 `notify_user`（LEGACY_CLI_ONLY_EXPERIMENTAL_KEYS 含 "notify_user"），或等 CLI 出 `--steer` 旗标。
- 为什么不做「中止+续轮」：`stratix_task_steer` 现有的中止+续轮 kimi 也吃（`-c`/`-S` 续轮机制在），
  但那是 stratix 通道已有的能力，本草案要把「不中断主轮的旁支提问」加进来。

**② 死后会话读取 = yes**

```text
$ ls ~/.kimi-code/sessions/wd_stratix_01087689420e/session_29e2e2b6-803c-4d03-be99-83e51f4a95a8/
agents/  logs/kimi-code.log  notify/state.json  presence/  state.json
$ wc -l …/agents/main/wire.jsonl
156
$ python3 -c "…json.loads…"   # 156 行全部合法 JSON
context.append_loop_event ×116  usage.record ×18  context.append_message ×3  …
turn.ended / prompt.completed / file_history.checkpoint
```

- 会话存储三件套：
  1. `~/.kimi-code/session_index.jsonl`（全局索引：sessionId / sessionDir / workDir / clientKind / visibility / projectRoot）
  2. `~/.kimi-code/sessions/wd_<workdir-slug>/session_<uuid>/`（每会话目录）
  3. `…/agents/main/wire.jsonl`（对话正文 JSONL，纯 JSON 明文，156 行全可读）
- 存储格式是私有 wire 协议（`context.append_loop_event` 等），需要专用 parser（产品侧 `kimi-session-log.ts` 已有读口雏形）。

**③ 探活信号 = yes**

```text
$ cat ~/.kimi-code/sessions/wd_stratix_…/presence/2-73d096c8….json
{"version":1,"pid":2,"hostname":"omarchy","startedAt":1798143977797}
```

- `presence/<agentId>.json`：pid + hostname + startedAt —— 直接可验进程存活（kill(0)）。
- `notify/state.json`：`{"enabled":false}`（notify 开关状态，非心跳）。
- kimi 的 wire.jsonl 本身也是②级探活的「最近事件时间」来源（`session-event-liveness.ts` 已用 state.json）。

### 1.2 openclaw 型网关（本机 ~/.openclaw）

**① 活体旁支提问可行性 = yes（队列机制天然适配「父会话问进度」）**

```text
$ sqlite3 -readonly "file:$DB?immutable=1" "SELECT COUNT(*) FROM session_pending_inputs"
373
$ sqlite3 -readonly "file:$DB?immutable=1" ".schema session_pending_inputs" | head -12
seq INTEGER PRIMARY KEY AUTOINCREMENT, input_id TEXT NOT NULL UNIQUE, session_key TEXT NOT NULL,
  session_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, run_id TEXT NOT NULL, request_hash TEXT NOT NULL,
  message_json TEXT NOT NULL, state IN ('queued','interrupted','cancelled') …
```

- `session_pending_inputs`（373 行）：父会话→子会话的注入队列（state=queued/interrupted/cancelled，含 idempotency_key）。
  「问进度」= 往活体 openclaw 会话的 pending_inputs 队列里投一条「报告当前进度」，
  子会话在下一拍（或下一轮边界）取队列、应答并写回 transcript。
- 队列语义是「下一拍投喂」不是「立刻打断」——比「中止+续轮」温和，适合进度询问（无中断开销）。
- 本机证据：373 行队列已有真实流量（queued/interrupted/cancelled 三态都有），机制在用。
- MCP 面：`acp_parent_stream_events` 表存在但 0 行——ACP 父流事件通道**未在用**（0 行），openclaw 的活体提问要走 pending_inputs 队列。

**② 死后会话读取 = yes（六执行体中最重：SQLite transcript + zstd 压缩事件）**

昨晚真实死任务验读（任务工作区登记：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798157838262_1/execution/logs|data` 是空目录）——

```text
$ sqlite3 -readonly "file:…/openclaw-agent.sqlite?immutable=1" \
    "SELECT session_key, status FROM session_nodes WHERE status='failed' ORDER BY updated_at DESC LIMIT 5"
agent:main:explicit:317b2c34-1f77-4382-a1a3-63277a5cd82a|failed|2026-12-25 00:43:06
agent:main:explicit:ca76da6a-…|failed|2026-12-24 08:55:06
…
```

完整验读链（第二张死任务卡 task_1798156438359_4 归属链实测）：

```text
$ sqlite3 -readonly "file:…?immutable=1" "…created_at BETWEEN 1798156430000 AND 1798156520000"
agent:main:explicit:c3bc71eb-…|done|2026-12-24 23:54:01
agent:main:explicit:79dca594-…|killed|2026-12-24 23:55:08
$ sqlite3 -readonly "file:…?immutable=1" "SELECT COUNT(*) FROM transcript_events WHERE session_id='79dca594-…'"
9
$ … "SELECT seq, message_role, substr(COALESCE(event_json,'(zstd)'),1,140) … ORDER BY seq DESC" →
```

第一张死任务卡 task_1798157838262_1 归属链（failed@2026-12-25 00:43:06）最后 10 条 transcript：

```text
seq 0-4: session/model_change/thinking_level_change/model-snapshot/openclaw.system-prompt（含 routeKey newapi/MiniMax-M3.1-Flash）
seq 5: user 消息（zstd blob，解码后 = 完整派单指令，含角色设定）
seq 6-7: (zstd) 工具轮
seq 8: assistant message
seq 9: {"type":"custom_message","customType":"run-failed-before-reply",
        "content":"⚠️ ⚠️ 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056) …"
        （= 真因：上游配额耗尽，new-api 402 类）
```

**验读结论**：死后会话读取链完整：任务号 → execution/logs+data（空）→ session_nodes（status=failed）→ transcript_events
（user 消息 zstd blob 解码）→ run-failed-before-reply（**真因 = Token Plan 用量上限 (2056)**，配额文案只在会话里，
stdout 一字不提——与 `claude-transcript.ts` 文件头 2026-12-07 事故同构，跨执行体通病）。

**③ 探活信号 = partial**

- ①级进程树 / ③级 /proc（产品侧已有）；②级会话事件流（openclaw-session-events.ts 已有）。
- 网关级探活：`session_nodes.status`（running/done/failed/killed/timeout）+ `updated_at`，
  但**无心跳文件**（对照 kimi presence、dsh 增长中的 zstd）。探活三件套里 openclaw 缺「心跳文件」这一最廉价信号。

### 1.3 claude-code

```text
$ claude --help | grep -E "resume|session|stream-json"
  --resume <session-id>, continues that session in the background under the same ID, or starts a copy and says so when …
  --print + --output-format=stream-json：双向流（--include-partial-messages 可收部分消息块）
```

**① 活体旁支提问可行性 = no（通道级）**

- CLI 旗标面没有 steer/inject/ask 类旗标；`--resume` = 重启续轮（进程重启，不是无侵入旁支提问）。
- `--print --output-format stream-json` 是「新进程接手会话」语义，也不是旁支提问。
- 判定 **no（通道级）**：`stratix_task_steer` 的「中止+续轮」是 claude 通道唯一问进度手段（任务保持 running）——
  与现有通道行为一致；无侵入旁支提问要等 CC 官方 steer/ask 旗标。

**② 死后会话读取 = yes**

```text
$ ls -lt ~/.claude/projects/-home-hotjp-Work-stratix-autopilot/*.jsonl | head -3
0155a5f0-8ecc-4a0e-bdcf-9bc2597a0867.jsonl  178KB  12月25日 09:30
$ tail -20 …jsonl | python3 -c "…json.loads…"
api-request-shape / api-request-blob / api-request / last-prompt / atis-latch / api-request-route / system ×9
```

- 存储位置：`~/.claude/projects/<项目路径 slug>/<sessionId>.jsonl`（项目目录名 = 工作目录路径的 `/`→`-` slug）。
- 格式：JSONL 明文，混合**业务消息 + 大量内部记账条目**（api-request-route / api-request-blob / last-prompt /
  atis-latch / tools-used 等），尾部 20 条里业务消息占比低——读口要按 type 过滤。
- worker 会话验读（task_1798151848049_6 的拾薪会话）：user 消息 = 派单指令原文，可读。

**③ 探活信号 = yes（jsonl mtime + 迟到记账条目）**

- 转写是追加式：`file mtime`（内部记账条目 api-request-* 照样带 timestamp，mtime 随记账跳动——
  `session-event-liveness.ts` 已注明「文件 mtime 会随记账跳动」）⇒ mtime 新鲜度 = ②级探活信号。
- ①级进程树 / ③级 /proc 已有。三级信号齐备。

### 1.4 minimax（mcode 0.9.2，npm 包 minimax-ai-code）

```text
$ mcode --version
0.9.2
$ mcode --help | grep -E "session|continue|print|json"
  --session [id]      open a Session by id, or browse Sessions
  -c, --continue      continue the latest Session in the current workspace
  --tui-mode <mode>   TUI mode: regular (default) or fullscreen
  --mode <mode>       Context mode: standard (default) or lightweight
```

**① 活体旁支提问可行性 = partial**

- CLI 旗标面：`--session`/`--continue` 都是「重开会话」语义（进程重启，不是旁支提问）。
- 存储面有旁支概念：`local_runtime_session_sidechats` 表（side_session_id ↔ main_session_id，FK 级联）——
  **mcode 桌面壳有 sidechat 概念，CLI（TUI）面没有暴露入口**。判定 partial（存储面有概念，通道面无入口）。
- 后台任务机制：`~/.minimax/background-tasks/bg_*` 目录（7644 字节目录项）——mcode 的后台任务在用，
  但那是**执行体自己派的后台任务**，不是父会话问进度口。

**② 死后会话读取 = yes**

```text
$ ls ~/.minimax/v2/sessions/2026/12/21/08-21-12-523-session_bXZzXzg1MTQ5MDMzMmJmNjQ2OTBhNDc0MWQ5N2Q1YTVlNzZh/
manifest.json  messages.jsonl  llm-call.json
$ head -c 700 manifest.json
{"schemaVersion":1,"sessionId":"mvs_851490332bf64690a4741d97d5a5e76a","createdAtMs":1797841272523,
 "source":"local-runtime","layout":"v2-final-dated-session",
 "paths":{"sessionDir":…, "ledger":…, "display":…, "snapshot":…}}
$ tail -1 messages.jsonl | cut -c1-200
{"message_id":"msg-6NiowcFtveHLycBmMczb8tOEYRumriEMju1_GhcyKaM","turn_id":…,
 "message":{"role":"assistant","content":[{"type":"task_id":"…","text":"转圈 ✧ 冒烟跑完了，mcode 收工。…
```

- 存储位置：`~/.minimax/v2/sessions/YYYY/MM/DD/<HH-MM-SS-ms>-session_<base64url>/{manifest.json,messages.jsonl}`。
- messages.jsonl 82 行全可读（assistant 文本含中文），manifest.json 自带 paths 自描述。
- 第二存储：`~/.minimax/v2/sqlite/runtime-state.sqlite`（`local_runtime_sessions` 表有 `parent_session_id` /
  `session_kind`（conversation/task/peek/channel/cron）等列）——**manifest 侧是文件，索引侧是库**，双存储形态。

**③ 探活信号 = yes**

- messages.jsonl 追加式（mtime 新鲜度）；`runtime-owner-leases/*.owner` 租约文件（含 pid）；
  `~/.minimax/run/mt-*/mcode-auth-lease-v1.sock` unix socket（活体进程的 auth 租约 socket）。
- ①级进程树 / ③级 /proc 已有。

### 1.5 dsh（DeepSeek Harness，本任务自己就在 dsh 通道上）

**① 活体旁支提问可行性 = no（通道级）**

- 通道现状：本任务派单走的 DSH 通道有**合同提问回路**（`.stratix-scratch/contract-question.json` 轮询机制，
  10s 轮询 `contract-answer.json`）——这是「worker→父」的**块等提问**（worker 停下来等回执，不是父→worker 的活体旁支提问）方向反的。
- dsh CLI 面（`dsh --help`）：boot/patch/profile/resume 旗标，**无 steer/inject 旗标**。
- harness 事件面有 `step/start` 事件（`{"type":"session/set","seq":524,"time":…,"data":{"turn":1,"step":46}}`）——
  事件流有「步号」概念（step/start 事件），但 CLI 无注入旗标。判定 no（通道级）。
- 降级面：不可用时怎么办 → §2.4。

**② 死后会话读取 = yes**

```text
$ ls ~/.dsh/sessions/ | wc -l
402
$ find ~/.dsh/sessions/…task_1798163441177_7…/ -maxdepth 2
session-5c95ee2f-…/{session.lock, session.v4.jsonl.zstd}
$ zstd -dc session.v4.jsonl.zstd | tail -3 | cut -c1-200
{"type":"step/start","seq":524,…,"data":{"turn":1,"step":46}}
{"type":"assistant/message","seq":525,…,"data":{"turn":1,"step":46,"message":{…}}}
{"type":"tool/call","seq":526,…,"name":"bash","arguments":"<worker 正在跑的命令原文>"}
```

- 存储位置：`~/.dsh/sessions/<工作目录 slug 桶>/session-<uuid>/session.v4.jsonl.zstd`（402 个桶）。
- 格式：zstd 压缩 JSONL，`zstd -dc` 即读；`step/start` 带 `data.turn/step` 步号——**比 output_tail 更结构化的问进度底数**。
- **自指证据**：本会话文件 528 行（实时增长中——我写这份报告的动作正被实时记录）。

**③ 探活信号 = yes（自指证据：会话文件实时增长）**

- 本会话 zstd 文件实时增长（528 行且还在长）= 最强探活信号（比 pid 更真：文件在长说明会话在写事件）。
- `session.lock` 文件 + ①级进程树 / ③级 /proc 已有。
- 心跳类：无独立心跳文件，但会话文件增长本身就是心跳。

### 1.6 opencode

```text
$ opencode --version
PlatformError: Unknown: FileSystem.open (/home/hotjp/opencode/log/opencode.log) — EROFS: read-only file system
$ python3 …@opencode/cli/package.json
version: 2.6.7
package.json version 口径（mise 装的 @opencode/cli）= **2.6.7**。registry 报的 registry 报的 0.31.1 是另一套 numbering；以实测为准：装了，2.6.7。
```

**① 活体旁支提问可行性 = yes（存储面）**

- `session_inbox` 表：`{id, session_id, type, payload, delivery, wake_on_restart, enqueued_seq}`，
  FK→session_v2 ON DELETE CASCADE，索引 `(session_id, delivery, enqueued_seq)`——**存储面有投喂队列**，
  语义与 openclaw 的 pending_inputs 同构（投给会话、重启可唤醒）。
- CLI 进程面（当前 CLI 无 steer 旗标，0 行流量）→ 判定 yes（存储面）。

**② 死后会话读取 = yes**

```text
$ sqlite3 -readonly "file:…/opencode.db?immutable=1" ".schema session_v2" | head -20
CREATE TABLE session_v2 (id, project_id, workspace_id, parent_id, fork_session_id, fork_boundary, slug, directory, title, version, …)
$ sqlite3 -readonly "…?immutable=1" "SELECT (SELECT COUNT(*) FROM session_v2), (SELECT COUNT(*) FROM session_message)"
10 | 108
```

- 存储位置：`~/.local/share/opencode/opencode.db`（SQLite，`session_v2` + `session_message`（seq 追加式，data JSON）+
  `session_inbox`）。zstd：无（明文 JSON in SQLite）。
- 会话 10 条 / 消息 108 条。query = `SELECT data FROM session_message WHERE session_id=? ORDER BY seq`。
- `session_v2.parent_id` / `fork_session_id` / `fork_boundary` 列——存储面有「会话派生」概念。

**③ 探活信号 = yes**

- `session_message.seq` 追加式（最近 seq 时间 = ②级探活）；`event` 表（事件总线，当前 0 行——CLI 面未接线）。
- ①级进程树 / ③级 /proc 已有。

---

## 2. 设计草案

### 2.1 capability 枚举（六执行体 × 三能力）

```ts
type ProbeVerdict = 'yes' | 'partial' | 'no';
interface ExecutorCapabilities {
  canSteer: ProbeVerdict;       // 活体旁支提问（不中断主轮）
  canReadSession: ProbeVerdict; // 死后（含活体）会话读取
  canProbe: ProbeVerdict;       // 产出证据之外的探活信号
}
```

| 执行体 | canSteer | canReadSession | canProbe |
|---|---|---|---|
| kimi | yes | yes | yes |
| openclaw | yes | yes | partial（无心跳文件；session_nodes.status + updated_at 顶上） |
| claude-code | no（通道级；中止+续轮顶上） | yes | yes |
| minimax | partial（存储面 sidechats，通道面无入口） | yes | yes |
| dsh | no（通道级；contract-question 回路是反方向） | yes | yes |
| opencode | yes（存储面 session_inbox，通道面 0 流量） | yes | yes |

### 2.2 session_tail 事件 schema（草案 v1）

**来源**：复用 stratix 侧 `sessions`/`session_events` 骨架（§0.1），新增事件类型 `session_tail`（与 task_started/step/
output_tail/completed/failed 同列），或 task-run 会话的 `output_tail` 事件的 `text` 里带结构化前后缀。
推荐**新事件类型**（`session_tail`），理由：来源不是 worker stdout，而是**执行体自己的会话存储**——与 output_tail（stdout 尾部）正交。

| 字段 | 类型 | 说明 |
|---|---|---|
| `session_id` | TEXT | stratix 侧 task_run 会话 id（session_task_run_<ts>_<n>） |
| `seq` | INTEGER | 会话内序号（事件信封的 seq，与现有事件信封同一口径） |
| `type` | TEXT | 恒 'session_tail' |
| `executor` | TEXT | 执行体标识（kimi / openclaw / claude-code / minimax / dsh / opencode） |
| `executor_session_ref` | TEXT | 扷行体侧会话引用（kimi: sessionDir；claude: jsonl 路径；openclaw: session_key; minimax: manifest.sessionId；dsh: session uuid；opencode: session_v2.id） |
| `tail` | TEXT | 尾部内容（各执行体尾部 N 条的摘要串，§2.2.1 截断规则） |
| `tail_count` | INTEGER | 实际计入尾部的条数 |
| `source_time` | INTEGER | 尾事件时间（执行体侧最新事件时间戳 ms；探活共用这个值） |
| `truncated` | 0\|1 | 尾部是否被截断 |
| `created_at` | INTEGER | stratix 侧落库时刻 ms |

#### 2.2.1 截断规则（v1 口径）

- 尾部 N 条（N=20 缺省，env 可调 `SX_SESSION_TAIL_N`）。
- 每条：取 type/role + 正文前 200 码点；超出截断并打 `…`；
- 总长上限 8000 码点（与 `stratix_task_steer` instruction 上限同源），超出再截：从头部丢条、保尾部。
- zstd 库（dsh / openclaw zstd blob）先 `zstd -dc`（或 zstd 库解压）再截。
- 死体读取（任务已 failed/cancelled）与活体读取同一 schema——「问进度」与「验尸」共用一条 schema。

### 2.2.2 截断规则重述（若走 output_tail 复用路线）

若产品侧决定不新增事件类型、复用 `output_tail` 事件，则 session_tail 的结构化字段折进 payload 的结构化前缀：
`[session_tail executor=<name> ref=<…> tail_count=<n> truncated=0|1 source_time=<ms>]\n<tail>`。
推荐仍是新事件类型（来源正交：stdout vs 执行体自己的会话存储）。

### 2.3 标准问进度动作（父会话对活体/死体的统一问法）

**统一问法（父会话侧一个动作，通道适配层按能力枚举分派）**：

```text
ask_progress(task_id):
  caps = capability(executor)             // §2.1 枚举
  case canSteer=yes:      steer_inject(task_id, "报告当前进度（不中断主轮）")   // openclaw pending_inputs / opencode session_inbox / kimi btw
  case canSteer=no 且 running: steer_stop_continue(task_id, "报告当前进度")    // stratix_task_steer instruction（中止+续轮）→ claude-code / dsh
  case canSteer=no 且 running: read_session_tail(task_id)                     // 不打扰，只读尾 20 条
  case 死体 (failed/cancelled/killed): read_session_tail(task_id)             // 验尸
  fallback：stratix_task_status + output_tail（stdout 尾部）—— 现状已支持，全执行体兜底
```

- 活体+canSteer=yes：投喂「报告当前进度」到注入队列（openclaw pending_inputs / opencode session_inbox / kimi btw）。
- 活体+canSteer=no：**只读尾 20 条不打扰**（session_tail 只读读口）。
- 死体：验尸 = read_session_tail（本单 §1.2 验读链已验证 openclaw 风暴全链可行）。
- fallback：`stratix_task_status` 的 output field + output_tail 事件（现状）。

### 2.4 标准化接入协议草案（探针步骤→能力声明→adapter 配置→验证套件→黑盒降级默认）

> **状态（@since task_1798348032321_13）：已落地** —— 探针 `src/stratix-gateway/mcp/tools/executor-probe.ts`、
> 验证套件 `src/stratix-gateway/mcp/tools/executor-verify.ts`、编排 `scripts/executor-onboard-verify.mjs`、
> 实跑报告 `reports/executor-onboard/2026-12-27-verify.md`（V1–V6 全 pass）；落地记录见 `docs/AGENT-COMPAT.md` §12。

每步 = 副驾可执行命令 + 判据。探针命令全部只读。

**T1 探针步骤（每执行体五步）**

```bash
# T1 存储定位（判据：路径存在且 mtime 新鲜）
ls <executor-sessions-root> && stat -c %Y <latest-session-file>

# T2 读口验证（判据：能读出 ≥1 条可解析事件，能取最后 20 条）
<read-command> | tail -20   # kimi: wire.jsonl；claude: jsonl；openclaw/minimax/opencode/dsh: sqlite/zstd 读链

# T3 活体注入口探测（判据：注入队列表 / socket / CLI 旗标任一存在）
sqlite3 … ".tables" | grep -E "pending_inputs|inbox|sidechat"   # openclaw / opencode / minimax（存储面）
<cli> --help | grep -E "steer|inject|ask"                        # 通道旗标面（kimi/claude/minimax/dsh 均无 → 通道级 no/partial）
# kimi: 存储面 presence + notify/state.json + turn.steer（进程内能力，headless 接不到 → yes 靠 fork btw 机制在、通道接入走 notify_user 或等旗标）

# T4 探活信号探测（判据：pid 文件 / mtime 增长 / 租约 / 锁文件任一存在）
cat <presence-or-lock-file>; stat -c %Y <session-file>   # kimi presence / dsh zstd 增长 / minimax leases / openclaw status+updated_at

# T5 死任务验读（判据：能从 session_nodes/manifest/session 桶反查到死会话并读出最后 20 条）
sqlite3 … "SELECT … FROM session_nodes WHERE status='failed' ORDER BY updated_at DESC LIMIT 5"   # openclaw
```

**T2 能力声明（capability manifest，进 adapter 配置）**

```jsonc
// reports/design/executor-capability-matrix.md §2.1 的机器可读版，进 adapter 配置（manifest.ts 同列）
{
  "kimi":     { "canSteer": "yes", "canReadSession": "yes", "canProbe": "yes",
                "sessionRef": "~/.kimi-code/sessions/<wd>/session_<id>/agents/main/wire.jsonl" },
  "openclaw": { "canSteer": "yes", "canReadSession": "yes", "canProbe": "partial",
                "sessionRef": "~/.openclaw/agents/<agent>/agent/openclaw-agent.sqlite#transcript_events" },
  "claude-code": { "canSteer": "no", "canReadSession": "yes", "canProbe": "yes",
                "sessionRef": "~/.claude/projects/<slug>/<sessionId>.jsonl" },
  "minimax": { "canSteer": "partial", "canReadSession": "yes", "canProbe": "yes",
                "sessionRef": "~/.minimax/v2/sessions/YYYY/MM/DD/…-session_*/messages.jsonl" },
  "dsh":      { "canSteer": "no", "canReadSession": "yes", "canProbe": "yes",
                "sessionRef": "~/.dsh/sessions/<cwd-bucket>/session-<uuid>/session.v4.jsonl.zstd" },
  "opencode": { "canSteer": "yes", "canReadSession": "yes", "canProbe": "yes",
                "sessionRef": "~/.local/share/opencode/opencode.db#session_message" },
}
```

**T3 adapter 配置（manifest.ts 同列，只加元数据不改执行逻辑）**

```ts
// /home/hotjp/Work/stratix-autopilot/src/app/services/cli-transport/manifest.ts
// 在现有 manifest 里加 capabilities 字段（探针 T1–T5 的结果持久化），不改任何执行逻辑。
export interface ExecutorManifestEntry {
  // …existing fields…
  capabilities?: {
    canSteer: ProbeVerdict; canReadSession: ProbeVerdict; canProbe: ProbeVerdict;
    sessionTail?: { path: string; format: 'jsonl' | 'sqlite' | 'zstd-jsonl' | 'sqlite-zstd-blob' };
  };
}
```

（`ProbeVerdict` / `ExecutorCapabilities` 复用 §2.1 的枚举定义；manifest.ts 只加元数据字段，不改任何执行逻辑。）

**T4 验证套件（副驾可执行，全部只读）**

```bash
# V1 矩阵自检（判据：本报告 §2.1 表六执行体 × 三能力 = 18 格全有判定）
```

验证套件完整清单（V1–V6，全部只读、副驾可执行）：

```bash
# V1 矩阵自检：本报告 §2.1 六执行体×三能力 = 18 格全有判定
grep -oE "\b(yes|partial|no)" reports/design/executor-capability-matrix.md | wc -l   # ≥ 18

# V2 读口验证（判据：各执行体能读出最后 20 条）
tail -20 ~/.kimi-code/sessions/<wd>/session_*/agents/main/wire.jsonl
tail -20 ~/.claude/projects/<slug>/*.jsonl
sqlite3 -readonly "file:~/.openclaw/agents/main/agent/openclaw-agent.sqlite?immutable=1" "SELECT … transcript_events … ORDER BY seq DESC LIMIT 20"
tail -20 ~/.minimax/v2/sessions/YYYY/MM/DD/…/messages.jsonl
zstd -dc ~/.dsh/sessions/<bucket>/session-*/session.v4.jsonl.zstd | tail -20
sqlite3 -readonly "file:~/.local/share/opencode/opencode.db?immutable=1" "SELECT … session_message … ORDER BY seq DESC LIMIT 20"

# V3 探活信号验证（判据：每执行体至少一个非产出证据的探活信号）
cat ~/.kimi-code/sessions/<wd>/session_*/presence/*.json        # pid + startedAt
stat -c %Y ~/.dsh/sessions/<bucket>/session-*/session.v4.jsonl.zstd  # mtime 增长
ls ~/.minimax/v2/runtime-owner-leases/*.owner                    # 租约

# V4 死任务验读回归（判据：能反查到 failed 会话并读出死因）
sqlite3 -readonly "file:…/openclaw-agent.sqlite?immutable=1" "…run-failed-before-reply…"

# V5 steer 注入面验证（判据：注入队列表存在）
sqlite3 … ".tables" | grep -E "pending_inputs|session_inbox|sidechats"

# V6 无侵入性验证（判据：全套验证命令只读，不写执行体存储）
# 人工判据：T1–T5 + V1–V6 命令清单里没有写命令（无 INSERT/UPDATE/append/kill）——本报告的命令清单本身即证据
```

**T5 黑盒降级默认（canReadSession=no 或读口失效时的行为契约）**

| 情形 | 降级行为 | 判据 |
|---|---|---|
| 读口失效（路径不存在 / parse 失败） | canReadSession 降为 no，问进度回落 output_tail + `stratix_task_status` | T2 判据失败 ⇒ 降级 |
| 探活失效 | canProbe=no → 看门狗退回「输出静默+①级进程树」双条件判死 | session-event-liveness 回落 null（现状） |
| steer 失效（通道级 no） | 问进度回落「中止+续轮」或只读尾 20 条（§2.3 case 分派） | T3 判据失败 ⇒ 降级 |
| 装了但版本/格式变更 | 探针 T1–T5 重跑，能力重声明（探针可重跑=能力声明可刷新） | 接入新执行体时重跑 T1–T5 |

### 2.5 三档接入策略与扩展接口契约

**档位一：零代码配置档**（能力声明+读口参数全配置，不写码）
- 路径：adapter 配置文件（manifest 同列的配置文件，或 `~/.stratix/config`）。
- 适用：canReadSession=yes 且格式在既有 parser 支持列表内（jsonl / sqlite / zstd-jsonl）。
- 判据：探针 T1–T5 过 → 配置档声明三能力 → V1–V6 过 → 激活。

**档位二：格式模板填充档**（新执行体格式在既有 parser 家族内，填模板即接入）
- 路径：adapter 配置里声明 `format` 字段（jsonl / sqlite / zstd-jsonl / sqlite-zstd-blob）+ 字段映射模板
  （事件类型字段名、role 字段名、时间字段名、seq 字段名）**模板填充**。
- 适用：格式在既有 parser 家族内（JSONL 或 SQLite 事件流）但字段名不同的新执行体。
  （本机 mise 另装 8 个 CLI 未调研：cursor-agent / qwen / amp / crush / grok / copilot / codex / gemini-cli —— 不在合同内，不扩范围。）
- 切换：读口代码**不改**（既有 parser 家族 + 字段映射），只填模板。

**档位三：副驾写码扩展档**（新执行体格式在家族外，写 adapter 代码）
- 契约：扩展代码限定实现固定 Adapter 接口（三能力+读口+探针），落沙箱扩展目录不动 core，
  激活前必须过验证套件（V1–V6）。
- 落点：`src/app/services/cli-transport/adapters/`（既有目录，产品侧已存在）——沙箱扩展目录不动 core。
- 接口契约（固定接口，扩展实现它，不碰 core）：

```ts
export interface ExecutorAdapter {
  readonly id: string;                        // 'kimi' | 'openclaw' | …
  readonly capabilities: ExecutorCapabilities; // §2.1 枚举
  // 死后/活体读取：返回尾 N 条（截断规则 §2.2.1）
  readSessionTail(ref: string, n: number): Promise<SessionTailEntry[]>;
  // 活体旁支提问：canSteer=yes 才实现；no/partial 抛 NotSteerableError
  steer(taskId: string, instruction: ExecutorSteerInput): Promise<ExecutorSteerResult>;
  // 探活：返回非产出证据的探活信号（pid 文件 / mtime / 租约）
  probe(sessionRef: string): Promise<ProbeSignal | null>;
}
```

- 激活门禁：T1–T5 探针 → 能力声明 → adapter 配置 → 验证套件 V1–V6 过 → 激活；问进度动作按能力枚举分派（§2.3）；黑盒降级默认（§2.4 T5）。
- 禁：不动 core（src/app/services/cli-transport/{transport.ts,runtime.ts,task-service.ts} 不在扩展落点内）。

---

## 3. 实测约束遵守声明

- 全程只读实测：所有命令是 ls / stat / cat / head / tail / wc / grep / sqlite3 -readonly / zstd -dc / python json 解析；
  对执行体存储**零写入**（openclaw/dsh/minimax/opencode 库全部 `-readonly` 或 `?immutable=1` 打开）。
- 未跑产品代码，未改任何产品代码/配置；报告落 reports/，不碰 src/。
- 未登录、未付费、未提交任何携带凭据的外部请求。
- 术语按 docs/UBIQUITOUS-LANGUAGE.md；全文带绝对路径或仓内路径，无「那个文件/这个目录」式指代。

## 4. 遗留与建议（非合同，供 owner 决策参考）

- 「task_run 1661 行 / output_tail 9.4%」的口径要在哪张库上统计要钉死（§0.1 实测 0 事件 vs owner 9.4%）——
  建议钉死 `/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite` 为覆盖率统计口径库。
  （注：本单不写产品代码，只是把口径钉死建议进报告。）
- 本机 mise 另装了 cursor-agent / qwen / amp / crush / grok / copilot / codex / gemini-cli（本机 mise 装 9 个 CLI，本次六执行体是合同内的，未列入合同的九个不扩范围）。
- claude-code 通道的问进度降级面：在等 CC 官方 steer/ask 通道级旗标的同时，
  「中止+续轮」是现状唯一手段——建议把「中止+续轮」问进度的轮次开销写进车道画像。
- kimi 通道的活体提问有两条路：等 CLI 出 headless steer 旗标，或走 `notify_user` 实验旗标（LEGACY_CLI_ONLY_EXPERIMENTAL_KEYS）。
  建议先走「中止+续轮」+ session_tail 只读，等旗标成熟再升级无侵入。
