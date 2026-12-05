# task_218 / cc-kimi — Claude Code Harness × `kimi/k3.1-pro`

受控实验执行记录：外层只负责真实启动指定 Harness 并归档原始证据，内层答案不做任何改写。

## 1. 实际命令语义

一次性执行（无重试、无改题、外层不代答），由 `/tmp/cc-kimi-run.sh` 完成：

```bash
# 凭据：仅在 shell 内取值并导出给子进程，未 echo、未写入文件/argv/日志，结束后 unset
NEW_API_KEY="$(secret-tool lookup service new-api username stratix-local)"
export ANTHROPIC_API_KEY="$NEW_API_KEY" ANTHROPIC_AUTH_TOKEN="$NEW_API_KEY"
export ANTHROPIC_BASE_URL="http://127.0.0.1:3000"
export CLAUDE_CONFIG_DIR="/tmp/cc-kimi-cfg"        # install -d -m 700 新建，与 ~/.claude 隔离

claude -p --model kimi/k3.1-pro --output-format json \
  --permission-mode dontAsk --permission-prompts none \
  --disallowedTools Bash Read Write Edit Glob Grep WebFetch WebSearch Task NotebookEdit \
  < /tmp/cc-kimi-prompt.txt > raw-output.txt 2> stderr.txt
```

- **stdin**：同题原文逐字传入（UTF-8 文件），未追加任何评分暗示或格式提示。
- **工具策略**：所有工具一律禁用（见上），内层模型只能输出文本，既不会越权写入本组目录之外的路径，也无法读取其他实验组目录。
- **隔离**：`CLAUDE_CONFIG_DIR` 为本组专属新建目录（`install -d -m 700`）；未读取/写入 `~/.claude/settings.json`；未触碰主检出、其他 worktree、`.long-run-agent/`；未读取任何其他 `task-218` 组目录，也未读取 `/home/hotjp/Work/stratix-docs/reports/model-eval/`。
- **模型核对**：调用前经网关 `/v1/models`（携带 Bearer 凭据）确认 `kimi/k3.1-pro` 存在；运行后响应中 `modelUsage` / `canonicalModel` 均为 `kimi/k3.1-pro`，`fallback_credit=null`、无 fallback 迹象。

## 2. 文件清单

| 文件 | 说明 |
|------|------|
| `answer.md` | 内层最终答案原文，由 `raw-output.txt` 的 JSON `result` 字段机械提取（`json.load` → 直接写出，未改一字） |
| `raw-output.txt` | `claude --output-format json` 的原始 stdout 字节（2929 B） |
| `stderr.txt` | 原始 stderr 字节（80 B） |
| `metadata.json` | 固定字段的工程元数据（合法 JSON） |
| `report.md` | 本文件 |

`answer.md` 提取为机械操作：解析 JSON 取顶层 `result` 字符串写盘；无人工编辑、无标点/空格规整。

## 3. 真实退出 / HTTP 状态

- **exit_code**：`0`（runner 脚本自身亦返回 0）。
- **wallclock**：30883 ms（shell `date` 实测，起 `2026-12-05T23:34:41+08:00`，止 `2026-12-05T23:35:12+08:00`）；Claude Code 自报 `duration_ms=30618`、`duration_api_ms=30399`、`num_turns=1`、`stop_reason=end_turn`、`terminal_reason=completed`、`is_error=false`、`permission_denials=[]`、`safety_stops=0`。
- **http_status**：`null`。本次为 CC 组，Claude Code 的 JSON 结果未暴露逐请求 HTTP 状态码，`api_error_status` 亦为 `null`（无 API 错误）；为避免伪造，未以猜测值填充。网关侧逐请求状态码未采集，如需须由网关日志侧取得。
- **stderr 内容**：仅一行框架提示 `[claude-code:unrecognized_model] {"model":"kimi/k3.1-pro","query_source":"sdk"}` —— `kimi/k3.1-pro` 不是 Claude Code 内置别名，故有该提示；运行本身成功完成，响应回执的模型标识为 `kimi/k3.1-pro`。该行为未干预答案生成。
- **usage / cost**：`input_tokens=9861`、`output_tokens=1371`（其中 thinking 974）、cache 读写均为 0；`total_cost_usd=0.08358`（`costBasis=unknown`，为 Claude Code 自行估算值）。

## 4. 状态

`status = succeeded`（真实生成仅调用一次，未因答案内容好坏重跑）。
