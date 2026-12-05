# task_218 · cc-minimax 运行报告

组 id `cc-minimax` · Harness：Claude Code Harness · 请求模型：`MiniMax-M4`
本报告只记录本次运行的真实事实，不做自评分，不与其他组比较。

## 1. 实际命令语义

单次真实调用，工作目录 `/tmp/cc-minimax-run`（空的临时目录，非仓库）：

```bash
CLAUDE_CONFIG_DIR=/tmp/cc-minimax-cfg \
ANTHROPIC_BASE_URL=http://127.0.0.1:3000 \
ANTHROPIC_API_KEY=<shell 内由 secret-tool 取值，未落盘> \
ANTHROPIC_AUTH_TOKEN=<同上> \
claude -p --bare --strict-mcp-config \
  --model MiniMax-M4 \
  --output-format json \
  --max-turns 5 \
  --disallowedTools Bash Read Write Edit MultiEdit NotebookEdit Glob Grep \
    WebFetch WebSearch Task TodoWrite ExitPlanMode AskUserQuestion \
  --debug-file /tmp/cc-minimax-run/debug.log \
  "<同题原文，逐字传入>"
```

各开关的实际作用：

| 项 | 语义 |
|---|---|
| `-p --output-format json` | 非交互打印模式，stdout 输出 JSON 结果封装，原样重定向为 `raw-output.txt` |
| `--model MiniMax-M4` | 按合同请求模型；网关 `/v1/models` 中确存在该 id |
| `ANTHROPIC_BASE_URL=http://127.0.0.1:3000` | 本机 new-api 网关，承载 Anthropic Messages API |
| `CLAUDE_CONFIG_DIR=/tmp/cc-minimax-cfg` | 本组独立配置目录（`install -d -m 700` 创建）；未读取也未写入 `~/.claude/settings.json`，未触碰正在运行的其它 worker 配置 |
| `--bare` | 关闭 CLAUDE.md 自动发现、keychain/OAuth 读取与插件同步 —— 内层模型只收到题面原文，不含仓库指令与任何评分暗示 |
| `--disallowedTools …` | 禁用全部工具，使本次为单轮纯文本作答，对文件系统零副作用 |
| `--max-turns 5` | 兜底上限，防止异常循环；实际 `num_turns=1` |
| `--strict-mcp-config` | 不加载任何 MCP server |
| `--debug-file` | 调试日志写到 `/tmp` 临时目录（已确认不含密钥） |

调用次数：真实生成仅执行 **1 次**，未因答案好坏重跑、未改题、未由外层代答。唯一的预检查是 `claude … --help` 参数解析自检（exit 0，不触发任何 API 请求）。

## 2. 凭据处理

- 密钥仅在 shell 变量中由 `secret-tool lookup service new-api username stratix-local` 取值，随后 `export ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`，运行结束即 `unset`。
- 未 echo/printf 密钥，未写入任何 argv、文件或日志；对 `answer.md` / `raw-output.txt` / `stderr.txt` 逐文件做了明文匹配扫描，均为 clean。
- 调试日志 `/tmp/cc-minimax-run/debug.log` 同样做过明文匹配扫描，密钥未出现。

## 3. 真实退出 / HTTP 状态

| 指标 | 实测值 | 来源 |
|---|---|---|
| 进程退出码 | `0` | shell `$?` |
| harness 结果 | `type=result`, `subtype=success`, `is_error=false` | `raw-output.txt` |
| 停止原因 | `stop_reason=end_turn`, `terminal_reason=completed` | `raw-output.txt` |
| 轮次 | `num_turns=1` | `raw-output.txt` |
| `api_error_status` | `null`（无 API 错误） | `raw-output.txt` |
| 上游 HTTP 状态码 | **null（未观测到）** | 见下 |
| 首字节延迟 | 1214ms（dispatch 后） | 调试日志 `[API:timing] first byte after 1214ms` |
| 墙钟耗时 | `111615 ms` | shell `date +%s%3N` 实测 |
| API 耗时 | `duration_api_ms=111346` | `raw-output.txt` |
| 用量 | in=245 / cache_read=128 / out=11532（其中 thinking=11206） | `raw-output.txt` |
| 成本 | `total_cost_usd=0.289589` | `raw-output.txt` |

**HTTP 状态码说明（不估填）**：Claude Code 的 print 模式不向上暴露上游 HTTP 状态码，其调试日志也只记录请求路径 `/v1/messages` 与首字节时序，无状态码字段；网关容器为 Docker 运行，本机用户无 docker socket 权限、也无法读取 `/proc/<pid>/root`，因此网关侧访问日志不可读。综上本次没有观测到数值型状态码，`http_status` 记为 `null`，并在 `metadata.json` 的 `command_semantics` 中同样写明。请求成功的证据是流式响应已开始且以 `end_turn` 正常结束，但这些不构成状态码观测值。

## 4. stderr 说明

`stderr.txt` 仅一行，内容为 Claude Code 对非 Anthropic 官方模型名的告警：

```
[claude-code:unrecognized_model] {"model":"MiniMax-M4","query_source":"sdk"}
```

该告警未阻断请求：请求确实路由到 `MiniMax-M4`（`modelUsage` 键为 `MiniMax-M4`，`canonicalModel` 为 `minimax-m4`），并成功返回完整答案。

## 5. 交付文件清单

| 文件 | 内容 |
|---|---|
| `answer.md` | 内层最终答案原文，由 `jq -r '.result' raw-output.txt` 机械提取，随后**仅做行尾空白清理**（删除每行行尾空格）；正文文字、行序与内容一字未改。规范化（每行 `rstrip` + 整体 `strip`）后与原始 JSON 的 `result` 字段完全一致：两侧规范化内容 md5 同为 `00ba76829bce3bed65325bad75117fe9`（原始 `result` 字段未清理时的 md5 为 `feac1cadf1611b670a5a4407e469641b`，差异仅为那 4 处行尾空格） |
| `raw-output.txt` | `claude -p --output-format json` 的 stdout 原始字节（2646 B），未改写 |
| `stderr.txt` | stderr 原始字节（77 B），未改写 |
| `metadata.json` | 固定 15 字段的元数据，时间/耗时/退出码/用量/成本均取自实测 |
| `report.md` | 本文件 |

答案篇幅（机械统计）：非空白字符 395；原始 `result` 字段字面长度 407 字符，`answer.md` 清理行尾空白后为 399 字符（加结尾换行共 400 字符 / 963 字节）—— 由内层模型自行控制，外层未做任何裁剪或补写。

**关于 `git diff --check`（R2 修订）**：R1 交付的 `answer.md` 第 1–4 行保留了内层模型 markdown 硬换行所用的两个尾随空格，父聚合在 `git diff --check origin/master...HEAD` 上报出 4 处 `trailing whitespace`（R1 自身只在工作区执行 `git diff --check`，未检查已提交区间，故未发现）。R2 按父聚合要求删除 `answer.md` 全部行尾空格，未改动任何文字、顺序或内容；`raw-output.txt` 保持原始字节不动（与 R1 的 git blob 逐字节一致）。复核结果：`git diff --check d46e344daaaca8be6d805af8e095c1016053846b..HEAD` 通过，退出码 0；`report.md` / `metadata.json` / `raw-output.txt` / `stderr.txt` 四个文件均无任何空白告警；答案内容未重跑模型、未重新请求。

## 6. 隔离与合规自查

- 本次仅写入 `reports/model-eval/task-218/cc-minimax/`（仓库内唯一改动）；临时产物只在 `/tmp/cc-minimax-cfg`、`/tmp/cc-minimax-run`。
- 未读取任何其它 `task-218` 组目录，未读取 `/home/hotjp/Work/stratix-docs/reports/model-eval/` 下的既有答案。
- 未 push / PR / merge / rebase / amend，未写主检出、其他 worktree 或 `.long-run-agent/`。
- 内层答案只做机械提取 + 行尾空白清理，外层零改写、零补答。
