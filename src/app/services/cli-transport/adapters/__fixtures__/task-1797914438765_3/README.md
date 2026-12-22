# task-1797914438765_3 fixtures（AGENT-COMPAT §8 P0-3 · S3：response schema 真机样例）

任务号 task_1797914438765_3（S3：response schema 接生产调用方 + 真实样例入仓）。

## 采集环境（真机事实）

| 项 | 值 |
| --- | --- |
| CLI | `claude` **2.1.354**（`claude --version` 实读；`system/init` 事件自报 `claude_code_version=2.1.354`） |
| 模型 | `MiniMax-M3.1-Flash`（事件自报 `model`；走 `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic` 的 Anthropic 兼容口） |
| 凭据来源 | `apiKeySource=ANTHROPIC_API_KEY`（**枚举名**，事件里没有密钥值） |
| 采集日期 | 2026-12-22 |
| 平台 | Linux（omarchy），工作目录 `/tmp/s3-prod/work`（空目录，无仓库内容） |
| 采集方式 | 跑批脚本先把 argv **逐字落盘**再 `exec claude` ⇒ argv 文件与 stdout **同源同轮** |

## 真实性标注（real-machine | synthesized）

> 词表与纪律见 `task-1797444860067_17/README.md`（同一套口径）：`real-machine` = 本机真机执行的
> **原始输出，一字未改**；`synthesized` = 本仓自造。
> **本目录五份全部是 `real-machine`** —— 本单没有任何合成样例（不许拿合成样例冒充实测）。

## 文件清单

| 文件 | 真实性 | 出处 | 用途 |
| --- | --- | --- | --- |
| `claude-code-2.1.354-json-schema-reviewer-turn.jsonl` | `real-machine` | 2026-12-22 真机跑批：claude 2.1.354 带 `--json-schema <review-response.schema.json>` 跑一条**成功回合**（exit 0 · `subtype=success` · `is_error=false` · `num_turns=3`），stdout 逐字入仓 | **schema 面终局形状**：assistant 正文是 JSON 串 → `StructuredOutput` 工具调用（`input` 是对象）→ result 信封带 `structured_output`（对象）+ `result`（同值 JSON 串） |
| `claude-code-2.1.354-json-schema-argv.txt` | `real-machine` | 同一跑批的**命令行逐字记录**（每行一个参数） | 生产 argv 形态证据：`-p <prompt> --output-format stream-json --verbose --permission-mode bypassPermissions --json-schema <JSON 串>` —— 与 claude adapter 的 `buildArgs` 产出的旗标序列同形 |
| `review-response.schema.json` | `real-machine` | 同一跑批传给 `--json-schema` 的**逐字节参数**（＝生产代码里 `EVAL_OPTIMIZE_REVIEW_SCHEMA` 的序列化结果，逐字节相同） | reviewer 的 JSON 合同：decision(enum) / summary / differences(path 可 null) + `required` + `additionalProperties:false` |
| `claude-code-2.1.354-json-schema-resume-turn.jsonl` | `real-machine` | 2026-12-22 真机跑批：对上面那条回合的 session_id 做 `--resume` + `--json-schema` 的**续会话回合**（exit 0 · `subtype=success` · `is_error=false`） | 修复轮（reviewer 返修时续同一会话）路径的证据：`--resume` 与 `--json-schema` **可以同时给**；且这一轮 assistant **没有正文**（只调了 `StructuredOutput` 工具）⇒ 终局结构化结果只能从 result 信封的 `structured_output` 取 |
| `claude-code-2.1.354-json-schema-resume-argv.txt` | `real-machine` | 同一续会话跑批的**命令行逐字记录** | 续会话 argv 形态证据：`--resume <session_id>` 与 `--json-schema <JSON 串>` 同时在 argv 里（旗标不互斥） |

## 关键事实（守卫测试逐条钉住）

1. **`--json-schema` 被 CLI 接受**：真机成功回合 exit 0、`subtype=success`、`is_error=false`。
2. **终局结构化结果在 `result` 信封的 `structured_output`**（对象），`result` 字段是同值 JSON 串。
3. **assistant 正文可能没有 JSON**：`…-resume-turn.jsonl` 里 assistant 只发了 `StructuredOutput`
   工具调用 ⇒ 只看正文会取不到终局输出（这是 claude adapter 把 `structured_output` 上送成
   `message` 的直接理由）。
4. **正文与 `structured_output` 可能同值重复**（第一份样例里正文也写了 JSON）⇒ 取
   「最后一条 message」的调用方天然拿到终局那份。
