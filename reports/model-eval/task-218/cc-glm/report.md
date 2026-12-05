# task_218 · cc-glm 组执行报告

- 组 id：`cc-glm`
- Harness：Claude Code Harness（`claude` CLI v2.1.337）
- 请求模型：`glm-5.3-flash`
- 状态：**succeeded**（真实生成 1 次，无重跑、无外层代答）

## 实际命令语义

```
cd /tmp/task218-ccglm-run
export ANTHROPIC_BASE_URL=http://127.0.0.1:3000
export CLAUDE_CONFIG_DIR=/tmp/task218-ccglm-cfg
export ANTHROPIC_API_KEY="$NEW_API_KEY" ANTHROPIC_AUTH_TOKEN="$NEW_API_KEY"
claude -p --model glm-5.3-flash --output-format json "$(cat /tmp/task218-ccglm-run/prompt.txt)"
```

- 题面以 UTF-8 文本文件保存，逐字作为唯一位置参数传入，**未追加任何系统提示、评分暗示或额外约束**。
- `NEW_API_KEY` 由 `secret-tool lookup service new-api username stratix-local` 在 shell 内取值，随后 `unset`；密钥未 echo/printf，未写入 argv、文件或任何交付物。
- 隔离：`install -d -m 700 /tmp/task218-ccglm-cfg` 作为独立 `CLAUDE_CONFIG_DIR`（全新目录，未读写 `~/.claude/settings.json`，未触碰正在运行的 worker 配置）；cwd 为 `/tmp/task218-ccglm-run`（仓库之外，内层会话不会注入本仓库的项目级 `CLAUDE.md`）。
- 写入范围：仅本组目录 `reports/model-eval/task-218/cc-glm/`。

## 真实运行结果

| 项 | 实测值 |
|---|---|
| started_at | 2026-12-05T23:33:39+08:00 |
| completed_at | 2026-12-05T23:34:20+08:00 |
| wallclock_ms | 40692 |
| exit_code | 0 |
| harness `subtype` / `is_error` | `success` / `false` |
| harness `stop_reason` / `terminal_reason` | `end_turn` / `completed` |
| `num_turns` | 1 |
| `api_error_status` | `null`（无 API 错误） |
| 模型回执 | `modelUsage` 仅含 `glm-5.3-flash`（`canonicalModel: glm-5.3-flash`） |
| 用量 | in 11224 / out 1779 / cache_read 512 / cache_create 0 / thinking 0 |
| 成本 | `total_cost_usd` = 0.100851（`costBasis: unknown`，为 harness 自报值） |
| 时延 | `duration_ms` 37453，`duration_api_ms` 37372，`ttft_ms` 31252，`first_content_frame_ms` 4770 |

### 关于 http_status

外层 worker 未直接发起 HTTP 请求（内层调用由 Claude Code CLI 内部完成），因此 `http_status` 记为 `null`，不做估填。可佐证的客观事实：

- 生成前单独探测代理 `GET http://127.0.0.1:3000/v1/models`：无凭据返回 **HTTP 401**，带同一 Bearer 凭据返回 **HTTP 200**，模型清单中包含 `glm-5.3-flash`。
- 生成过程 harness 自报 `api_error_status=null`、`subtype=success`、`is_error=false`，进程 `exit_code=0`。

### stderr 说明

`stderr.txt` 含两条无害 harness 提示，非失败信号：

1. `Warning: no stdin data received in 3s, proceeding without it.`
2. `[claude-code:unrecognized_model] {"model":"glm-5.3-flash","query_source":"sdk"}`

第二条表示 CLI 未在内置模型表里识别该 id，模型名按请求原样透传给代理，代理侧模型清单确实包含 `glm-5.3-flash`，且 `modelUsage` 回执确认了实际服务的模型。

## 文件清单

| 文件 | 内容 |
|---|---|
| `answer.md` | 内层最终答案原文（机械提取自 raw-output 的 `result` 字段，未改字，仅补一个结尾换行；616 字符） |
| `raw-output.txt` | `claude --output-format json` 的 stdout 原始字节（3019 B），未改写 |
| `stderr.txt` | harness stderr 原始字节（237 B），未改写 |
| `metadata.json` | 固定字段的工程元数据（`python3 -m json.tool` 校验通过） |
| `report.md` | 本文件 |

提取方式为机械解析：`json.load(raw-output.txt)["result"]` → `answer.md`，不涉及人工重写。

## 交付自检

- `python3 -m json.tool reports/model-eval/task-218/cc-glm/metadata.json` 通过。
- `git diff --check` 通过（见下）。
- 工作区改动仅限本组目录。

本报告不做自评分，也不与其他组比较。
