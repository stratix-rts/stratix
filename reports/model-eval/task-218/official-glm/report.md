# task-218 / 组 `official-glm` 执行报告

- 组 id：`official-glm`
- Harness：GLM 现有 Anthropic 兼容通道（本机 New API 的 GLM Coding 渠道）
- 请求模型：`glm-5.3-flash`
- 观测模型：`glm-5.3-flash`（来自响应体 `model` 字段）
- 执行时间（shell `date` 实测）：`2026-12-05T23:33:43+08:00` → `2026-12-05T23:34:10+08:00`，wallclock `26655 ms`
- 真实退出码：`0`　真实 HTTP 状态：`200`
- 最终状态：`failed`（传输成功，但内层答案被 `max_tokens` 截断，未取得可用答案）

## 实际命令语义

密钥仅在 shell 内取值并导出，用完 `unset`；未写入文件、argv、日志，未 echo/printf。

```
export NEW_API_KEY="$(secret-tool lookup service new-api username stratix-local)"
export ANTHROPIC_API_KEY="$NEW_API_KEY" ANTHROPIC_AUTH_TOKEN="$NEW_API_KEY"
python3 /tmp/task218-official-glm/run_request.py \
  reports/model-eval/task-218/official-glm/raw-output.txt \
  /tmp/task218-official-glm/http-meta.json
```

脚本内部（单次请求，无重试、无改题、外层不代答）：

- `POST http://127.0.0.1:3000/v1/messages`
- 请求头：`Authorization: Bearer $NEW_API_KEY`、`anthropic-version: 2023-06-01`、`content-type: application/json`
- 请求体：`{"model":"glm-5.3-flash","max_tokens":2048,"messages":[{"role":"user","content":<同题原文逐字>}]}`
- timeout 300s；响应体原始字节直接落盘为 `raw-output.txt`，HTTP 状态与响应头另存于 sidecar 后写入 `metadata.json`

本组为 API 组，未启动 Claude Code 子进程，因此未创建 `CLAUDE_CONFIG_DIR`；`ANTHROPIC_*` 变量按合同导出但未被任何 CC 进程消费。

## 结果（真实，未美化）

| 项 | 值 |
|---|---|
| HTTP 状态 | `200` |
| 响应 `content-type` | `application/json` |
| 响应 `stop_reason` | `max_tokens` |
| `usage.input_tokens` | `144` |
| `usage.output_tokens` | `2048`（恰好用满上限） |
| 响应字节数 | `7665` |
| `content` 块 | `thinking`（7095 字符）→ `text`（`"# 区块"`） |
| 退出码 | `0` |

内层模型的 thinking 块吃掉了几乎全部输出预算，最终 `text` 块只留下 Markdown 标题开头 `# 区块` 即被 `max_tokens` 截断，**没有**产出任何规范正文（比例/四态/色板/素材清单均无）。因此：

- `answer.md` 为**机械提取**的最终 `text` 块原文（逐字 `# 区块`），外层未改字、未补答、未二次生成；
- `status` 记为 `failed` 而非 `succeeded`，以免把截断伪装成成功；
- 完整的 thinking + text 原始 JSON 保留在 `raw-output.txt`，可复核截断位置。

按合同「真实生成只调用一次」，**未因答案质量重跑、未改题**。

## 文件清单

| 文件 | 内容 | 字节 |
|---|---|---|
| `answer.md` | 内层最终 `text` 块原文（`# 区块`，截断产物） | 9 |
| `raw-output.txt` | HTTP 响应体原始字节（未改写） | 7665 |
| `stderr.txt` | 请求进程原始 stderr（本次为空） | 0 |
| `metadata.json` | 合同固定字段的运行元数据 | — |
| `report.md` | 本文件 | — |

## 未能采集的数据

- `cost`：本机 New API 未返回计费/价格信息，`metadata.json` 中记为 `null` 并在 `error` 里说明，未估填。
- `model_observed` 来自响应体 `model` 字段（`glm-5.3-flash`）；无更细的版本后缀可读。

## 隔离与合规

- 仅写入 `reports/model-eval/task-218/official-glm/`（本组目录）；未读写其他 `task-218` 组目录，未读 `/home/hotjp/Work/stratix-docs/reports/model-eval/` 既有答案。
- 临时脚本写在 `/tmp/task218-official-glm/`，不在仓库内。
- 未 push / PR / merge / rebase / amend；未做自评分、未与其他组比较。
