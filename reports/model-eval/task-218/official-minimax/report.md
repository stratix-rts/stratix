# task-218 · official-minimax · 执行报告

> 本报告只描述本组实际执行的命令语义与客观结果，不做自评分，不与其他组比较。

## 组与通道

| 项 | 值 |
|---|---|
| group | `official-minimax` |
| harness | MiniMax 官方 Anthropic 兼容 API（经本机 New API 的 MiniMax Portal 渠道） |
| endpoint | `POST http://127.0.0.1:3000/v1/messages` |
| model_requested | `MiniMax-M4` |
| model_observed | `MiniMax-M4` |
| transport | http（Anthropic Messages 协议） |

## 实际命令语义

单次真实生成，**只调用一次**，未因结果好坏重跑、未改题、未由外层模型代答。

凭据：`NEW_API_KEY="$(secret-tool lookup service new-api username stratix-local)"` 在 shell 内取值，
经 `export ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` 语义提供给本次调用；使用后 `unset`。
密钥未经过 `echo`/`printf` 输出，未写入任何文件，也未出现在命令 argv 中
（请求头通过 `curl --config -` 从 stdin 传入）。

请求头：

```
Authorization: Bearer <NEW_API_KEY>
anthropic-version: 2023-06-01
content-type: application/json
```

请求体（`/tmp/task218-official-minimax/request.json`，唯一一条 user 消息、内容为同题原文逐字）：

```json
{"model":"MiniMax-M4","max_tokens":2048,"messages":[{"role":"user","content":"<同题原文逐字>"}]}
```

响应体原始字节 → `raw-output.txt`；curl 标准错误 → `stderr.txt`（本次为空）。

## 真实退出 / HTTP 状态

| 指标 | 实测值 |
|---|---|
| started_at | 2026-12-05T15:33:48Z |
| completed_at | 2026-12-05T15:34:16Z |
| wallclock_ms | 27991 |
| HTTP 状态 | `200` |
| curl 退出码 | `0` |
| `base_resp.status_code` | `0` |
| `stop_reason` | `max_tokens` |
| output_tokens | 2048（其中 thinking_tokens = 2048） |
| status（本次归档） | `failed` |

### 为什么记为 failed

调用链本身是成功的：HTTP 200、`base_resp.status_code=0`、curl 退出码 0。
但 **内层没有产出任何最终答案**：

- 响应 `content` 数组只有一个元素，`type = "thinking"`，**没有任何 `text` 块**；
- 2048 的 max_tokens 预算被思考过程全部耗尽（`output_tokens_details.thinking_tokens = 2048`），
  思考文本在句子中间被截断（尾部停在 "fence"）；
- `stop_reason = "max_tokens"`，说明是长度上限截断，而非模型正常收尾。

因此可机械提取的最终答案为空集，`answer.md` 按规定写为 **0 字节空文件**，不补答、不重跑、不伪造成功。
完整的思考流与截断现场原样保留在 `raw-output.txt`（8235 字节）中。

## 文件清单

| 文件 | 大小 | 说明 |
|---|---|---|
| `answer.md` | 0 B | 空文件——内层无 text 块，最终答案为空 |
| `raw-output.txt` | 8235 B | `/v1/messages` 响应体原始字节，未改写 |
| `stderr.txt` | 0 B | curl 标准错误，本次无输出 |
| `metadata.json` | 1837 B | 固定字段的机器可读元数据（`python3 -m json.tool` 通过） |
| `report.md` | 本文件 | 执行语义与客观结果 |

## 数据缺口说明

- `cost`：`/v1/messages` 响应体未返回任何计费字段，无实测数据，记为 `null`，未估填。
- `usage`：直接取自响应体 `usage` 字段原值。
- `model_observed`：取自响应体 `model` 字段原值。

## 自检

- `python3 -m json.tool reports/model-eval/task-218/official-minimax/metadata.json` 通过。
- `git diff --check` 通过。
- 本组目录之外无任何改动（未触碰其他 `task-218` 组目录，未读取 `/home/hotjp/Work/stratix-docs/reports/model-eval/`）。
