# task_218 / group `official-kimi` — 执行报告

角色：外层 Claude Code 执行 worker。本组只负责**真实启动指定内层 Harness、如实归档原始输出**，
不做自评分，不与其他组比较，不代替内层模型作答。

## 1. Harness 与调用方式

| 项 | 值 |
|---|---|
| Harness | Kimi Code 官方 CLI（`kimi` 2.9.0，`~/.local/share/mise/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi`） |
| 凭据 | 复用本机 CLI 既有 OAuth（`kimi provider list` → `managed:kimi-code type=kimi source=oauth`）。**未读取、未打印、未落盘任何凭据**；未使用 `secret-tool`，未设置/覆盖任何 `*_API_KEY`。 |
| 请求模型 | `kimi-code/k3.1-pro`（显式 `-m`） |
| 实际观测模型 | `kimi-code/k3.1-pro`（会话日志 `llm config` 行：`provider=openai model=k3.1-pro modelAlias=kimi-code/k3.1-pro thinkingEffort=high systemPromptChars=11104 toolCount=26`） |
| 生成次数 | **1 次**（未因答案好坏重跑、未改题、未由外层代答） |

## 2. 实际命令语义

工作目录：`/tmp/task218-official-kimi`（临时 scratch 目录，避免内层 Harness 在仓库内产生任何杂散写入；
同题原文写入该目录 `prompt.txt`，仅含题目本身）。

```
cd /tmp/task218-official-kimi
kimi -m kimi-code/k3.1-pro --output-format stream-json -p "$PROMPT" \
  > <report_dir>/raw-output.txt 2> <report_dir>/stderr.txt
```

- `$PROMPT` = `prompt.txt` 的逐字内容，与 SPEC 的「同题原文」完全一致：**未追加任何评分暗示、角色补充、字数提醒或格式要求**。
- stdout、stderr 均**原样重定向落盘**，未做过滤、截断或改写。
- 计时：调用前后各取一次 shell `date`（ISO-8601 与 epoch-ms），`wallclock_ms` 为两次差值。

### stdout 实际内容结构（`raw-output.txt`，3 行 stream-json）

| # | role / type | 内容 |
|---|---|---|
| 1 | `meta` / `system.version` | `version=2.9.0` |
| 2 | `assistant` | 内层最终答案全文（`.content`） |
| 3 | `meta` / `session.resume_hint` | session_id `session_da946e3f-4e90-459c-b2e1-265920357fda` |

### `answer.md` 的生成方式（机械提取）

用脚本读取 `raw-output.txt`，对每一行做 JSON 解析，拼接**所有 `role == "assistant"` 记录的 `.content` 字段**，
逐字节写入 `answer.md`。**未改字、未重排、未删改措辞**；无法机械提取的场景不存在（本次 assistant 记录结构规整）。
`answer.md` 内容与 `raw-output.txt` 第 2 行 `.content` 完全一致（933 bytes，无尾随换行）。

## 3. 真实状态

| 指标 | 实测值 |
|---|---|
| 进程 exit code | **0** |
| HTTP 状态 | **null** —— 本组不经由外层 HTTP 调用直连 API，传输由 Kimi CLI 自身负责，CLI 未向外层暴露 HTTP 状态码，故不估填 |
| stderr | **空（0 字节）** |
| 开始 / 结束时间 | `2026-12-05T23:33:34+08:00` → `2026-12-05T23:33:58+08:00` |
| wallclock | `24742` ms |
| usage | `output_tokens=1313`（取自会话日志 `llm response` 行：`outputTokens=1313, ttftMs=2962, streamDurationMs=20504`）。CLI 的 stream-json 未暴露 input token 数，故 `input_tokens=null`。 |
| cost | **null** —— CLI 未报告费用，且未做任何估算 |
| error | **null**（未发生错误） |
| status | **succeeded** |

**答案体量（客观统计，非评分）**：中文字符 205 个，总字符 388 个。

## 4. 文件清单

全部位于 `reports/model-eval/task-218/official-kimi/`：

| 文件 | 说明 |
|---|---|
| `answer.md` | 内层最终答案原文（由 `.content` 机械提取） |
| `raw-output.txt` | 内层 stdout 原始字节（stream-json，3 行） |
| `stderr.txt` | 内层 stderr 原始字节（空） |
| `metadata.json` | 固定 14 字段的机器可读元数据 |
| `report.md` | 本文件 |

## 5. 隔离与合规声明

- 本次仅写入 `reports/model-eval/task-218/official-kimi/`；仓库内无其他改动（`git status` 仅本目录 untracked）。
- 未读取任何其他 `task-218` 组目录，未读取 `/home/hotjp/Work/stratix-docs/reports/model-eval/` 下的既有答案。
- 未 push / PR / merge / rebase / amend。
- 未创建或修改任何 `CLAUDE_CONFIG_DIR`（本组不走 Claude Code 路径，非 CC 组）。
- 无秘密写入上述任何文件。

## 6. 验证

- `python3 -m json.tool reports/model-eval/task-218/official-kimi/metadata.json` → 通过。
- `git diff --check` → 通过（无输出）。
- 必需文件 4 件均存在，`stderr.txt` 为空文件符合预期。
