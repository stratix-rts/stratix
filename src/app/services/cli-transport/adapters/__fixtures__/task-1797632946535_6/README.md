# task-1797632946535_6 fixtures（opencode 通道真机样例第一刀）

任务号 task_1797632946535_6（AGENT-COMPAT §9：opencode 真机样例第一刀）。

**本目录里的每一份文件都是本机真机命令的原始输出，一字未改**（stdout / stderr 分文件落盘，
空 stderr 不落文件 —— 采集脚本只在 stderr 非空时保留 `.stderr.txt`）。

## 采集环境（影响可复跑性，必读）

| 事实 | 影响 |
| --- | --- |
| 本 worker 的沙箱把 `/home` 挂成**只读** | opencode 启动要写 `~/.local/share/opencode/log/opencode.log` ⇒ 直接跑报 `PlatformError: ... EROFS`。**绕法**：把 `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CONFIG_HOME` / `XDG_CACHE_HOME` 指到 worktree 内的可写目录（本仓用 `.probe/xdg-*`，采完即删，不入仓）。 |
| opencode 2.6.4 的**受管服务默认端口是 49374**（`opencode service set port <port>` 可改；`opencode service get` 为空即用默认） | 本机 49374 已被宿主机真实 opencode 服务占用 ⇒ `opencode auth list` 等走受管服务的子命令报 `Managed service port 49374 on 127.0.0.1 is already in use`。**绕法**：`opencode service set port 49375` 后再采。 |
| 本 worker 的 shell 里有 `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` 两个**环境变量**凭据 | `opencode auth list` 能列出这两条；但上游当场拒绝（401 `invalid x-api-key` / `authentication_error`）⇒ **没有一次成功的模型回合**。 |

采集时的 XDG 覆盖（相对 worktree 根）：

```bash
export XDG_DATA_HOME=$PWD/.probe/xdg-data XDG_STATE_HOME=$PWD/.probe/xdg-state \
       XDG_CONFIG_HOME=$PWD/.probe/xdg-config XDG_CACHE_HOME=$PWD/.probe/xdg-cache
```

## 文件清单

## 真实性标注（real-machine | synthesized）

> 两值互斥，**每份 fixture 必标**。标注落在本 README 的旁注列里，**不改文件名** ——
> 真机样例「一字未改」正是它存在的理由，改名会改掉引用它的声明与文档。
>
> | 标注 | 含义 |
> |------|------|
> | `real-machine` | 本机真机执行该 CLI（或其上游）的**原始输出**，一字未改入仓。 |
> | `synthesized` | 本仓**自造**的合成样例（按某版本事件合同人工构造），或本仓自造的探针/证据脚本 —— **不是** CLI 原始输出。 |
>
> 纪律：
>
> 1. `synthesized` 样例只能进**契约测试重放**，**不得**充当能力声明
>    （capability-registry / manifest）的实测证据 —— 守卫
>    `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` 会逐条查。
> 2. 守卫逐目录断言：本目录每个 fixture 文件都在下表清单里、真实性列是这两个值之一
>    （漏标 / 标错 / 清单里写着一个不存在的文件 ⇒ 红）。

## 文件清单

| 文件 | 真实性 | 采集命令（`opencode` v2.6.4） | 内容与用途 |
| --- | --- | --- | --- |
| `opencode-2.6.4-version.txt` | `real-machine` | `opencode --version` | 版本面：`opencode v2.6.4`（stderr 空）。 |
| `opencode-2.6.4-help.txt` | `real-machine` | `opencode --help` | 顶层命令面（含 `service` / `serve` / `auth` / `run` 子命令清单、`--standalone` / `--server` 全局旗标）。 |
| `opencode-2.6.4-run-help.txt` | `real-machine` | `opencode run --help` | `run` 子命令面：`--format`（choices: default, json）、`--session, -s`、`--model, -m`、`--server`；**无任何 JSON Schema 旗标**、**无 `--attach`**。 |
| `opencode-2.6.4-auth-list.txt` | `real-machine` | `opencode service set port 49375` → `opencode auth list` | 凭据面：两条**环境变量**凭据（Anthropic / DeepSeek）；上游当场拒绝 ⇒ 无可用凭据。 |
| `opencode-2.6.4-run-exec-turn.jsonl` | `real-machine` | `opencode run --format json "Reply with exactly: PONG-1797632946535_6"` | **adapter 的逐字默认 argv**（`buildArgs` 产出 `run --format json <prompt>`）跑出的一轮：`step_start` + `error{type:provider.auth, status:401}`。 |
| `opencode-2.6.4-run-standalone-exec-turn.jsonl` | `real-machine` | `opencode run --standalone --format json "…"` | 私有服务形态的同一轮：`step_start` + `error{type:provider.auth, status:401}`。 |
| `opencode-2.6.4-run-free-model-exec-turn.jsonl` | `real-machine` | `opencode run --standalone --format json --model opencode/deepseek-v4.1-flash-free "…"` | 免费模型形态：`step_start` + `error{type:provider.free-limit, status:429, retryAfterMs:3668000}` —— **唯一带 `retryAfterMs` 的限流帧**。 |
| `opencode-2.6.4-server-bus-events.sse.txt` | `real-machine` | `opencode serve --port 49999` + `curl -N http://127.0.0.1:49999/api/event` | **2.6.4 的 v2 事件总线真机流**（SSE）。用来钉一个事实：**总线信封是 `{id, created, type, location, data, durable}`，载荷在 `data` 里 —— 不是旧 SDK 的 `properties.part`**。这不是 adapter 的输入面（adapter 只吃 `run --format json` 的 stdout），故不进解析重放。 |

## 采不到的（原因如实记录，不编造）

| 想要的东西 | 状态 | 原因 |
| --- | --- | --- |
| 一次**成功**的模型回合（`text` / `tool_use` 事件） | **采不到** | 三条路径全灭：① 本机 `ANTHROPIC_API_KEY` 被上游判 `invalid x-api-key`（401）；② `DEEPSEEK_API_KEY` 被判 `authentication_error`（401）；③ `opencode/*-free` 免费模型被网关判 `provider.free-limit`（429，本机 IP 的免费额度已用尽）。⇒ 2.6.4 的 `text` / `tool_use` 载荷形状**本轮没有真机样例**，契约测试里对应断言只钉**信封层**（`part` 顶层 / `properties.part` 家族 B 的旧形状），不假装有真机正文。 |
| `opencode auth list` 在**宿主真实 XDG**下的输出 | **采不到** | `/home` 只读 ⇒ opencode 起不来（`PlatformError`）；父会话实测的 `No authenticated integrations` 来自宿主真实环境，本轮无法复现。 |

## 事件信封：2.6.4 实测结论

`run --format json` 的一行 = `{"type": <事件名>, "timestamp": <epoch 毫秒数字>, "sessionID": "ses_…", …载荷}`。

- 载荷在**顶层 `part`**（`{"type":"text","part":{…}}` / `{"type":"tool_use","part":{…}}`）——
  这是 2.6.4 的形状，**不是**旧 SDK 的 `properties.part`。
- 错误信封：`{"type":"error","timestamp":…,"sessionID":…,"error":{"type":"provider.auth"|"provider.free-limit"|"unknown","message":"…","status":401|429,"response":{"body":"…"}}}`；
  限流帧额外带 `retryAfterMs`（毫秒）。
