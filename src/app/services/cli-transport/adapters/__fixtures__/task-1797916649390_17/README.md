# task-1797916649390_17 fixtures（S3 续作：codex 旗标形态真机复核）

任务号 task_1797916649390_17（S3 续作：response schema 接生产调用方 + 真实样例入仓 · codex 侧）。

上轮（task_1797914438765_3）已入仓 claude 2.1.354 的 schema 面真机回合；本目录是**同主题的 codex 侧**
真机复核：把 `--output-schema` 的**旗标形态**（吃文件路径 vs 吃内联对象）在真机上坐实，
并采到一条 codex 侧的**成功回合**（终局消息符合 schema）。

## 采集环境（真机事实）

| 项 | 值 |
| --- | --- |
| CLI | `codex` **0.179.0**（`codex --version` 实读；本机 mise 装的 codex 有多版并存，本目录采的是 `~/.local/share/mise/installs/codex/0.179.0/bin/codex`） |
| 模型 | `glm-5.3-flash`（`~/.codex/config.toml` 的 `model` / `model_provider = "newapi"`） |
| 通道 | new-api 网关 `http://127.0.0.1:3000/v1`（`wire_api = "responses"`，密钥经 `NEWAPI_API_KEY` 环境变量注入） |
| 采集日期 | 2026-12-22 |
| 平台 | Linux（omarchy），工作目录 `/tmp/s3-codex-capture/work`（空目录，无仓库内容） |
| 采集方式 | 跑批脚本先把 argv **逐字落盘**，再用**同一组参数** exec ⇒ argv 文件与 stdout **同源同轮** |

## 真实性标注（real-machine | synthesized）

> 词表与纪律见 `task-1797444860067_17/README.md`（同一套口径）：`real-machine` = 本机真机执行的
> **原始输出，一字未改**；`synthesized` = 本仓自造。
> **本目录六份全部是 `real-machine`** —— 本单没有任何合成样例（不许拿合成样例冒充实测）。

## 文件清单

| 文件 | 真实性 | 出处 | 用途 |
| --- | --- | --- | --- |
| `codex-0.179.0-version.txt` | `real-machine` | 2026-12-22 真机 `codex --version` 逐字输出 | 本目录所有样例的 CLI 版本锚点 |
| `codex-0.179.0-exec-help.txt` | `real-machine` | 2026-12-22 真机 `codex exec --help` 逐字输出（5291 字节） | **旗标形态证据**：`--output-schema <FILE>` = 「Path to a JSON Schema file … Not supported with review」⇒ 吃**文件路径**、且与 review 模式互斥 |
| `codex-0.179.0-output-schema-argv.txt` | `real-machine` | 同一跑批的**命令行逐字记录**（每行一个参数，先落盘再 exec） | 生产 argv 形态证据：`exec --json --output-schema <FILE> --skip-git-repo-check <prompt>` —— 与 codex adapter 的 `buildArgs` 产出的旗标序列同形（`--output-schema` 吃路径，与 claude 的 `--json-schema` 吃内联 JSON **不同形**） |
| `codex-0.179.0-output-schema-turn.jsonl` | `real-machine` | 2026-12-22 真机跑批：codex 0.179.0 带 `--output-schema <FILE>` 跑一条**成功回合**（exit 0 · `turn.completed` · `usage` 有数），stdout 逐字入仓 | **codex 侧终局形状**：`thread.started` → `item.completed`（`agent_message`，text 就是符合 schema 的 JSON 串）→ `turn.completed`；终局结构化结果**在 agent_message 正文里**（不像 claude 那样另带 `structured_output` 字段） |
| `codex-0.179.0-output-schema-missing-file-stderr.txt` | `real-machine` | 同一跑批的**反证**：schema 文件缺席时的 stderr | **旗标形态的硬证据**：codex 自己报「Failed to read output schema file …: No such file or directory」⇒ `--output-schema` 的参数是**文件路径**（不是内联 JSON 串）——这是 codex 不进 reviewer「schema 面」的机器级依据 |
| `review-response.schema.json` | `real-machine` | 同一跑批传给 `--output-schema` 的**逐字节参数**（与 `task-1797914438765_3/review-response.schema.json` 逐字节相同，也与生产代码 `EVAL_OPTIMIZE_REVIEW_SCHEMA` 的序列化结果逐字节相同） | reviewer 的 JSON 合同：decision(enum) / summary / differences(path 可 null) + `required` + `additionalProperties:false` |

## 关键事实（守卫测试逐条钉住）

1. **`--output-schema` 被 CLI 接受**：真机成功回合 exit 0、`turn.completed` 带 usage。
2. **旗标吃文件路径**：schema 文件缺席 ⇒ codex 自己报「Failed to read output schema file」；
   help 原文也是 `<FILE>`（且「Not supported with review」）。
3. **codex 的终局结构化结果在 `agent_message` 正文**（`item.completed` → `type:'agent_message'` → `text`）
   ⇒ codex adapter 的解析层**原样上送成 message**（既有行为，零改动），
   严格 JSON 校验面直接可用（`parseEvalOptimizeReviewOutput` 过）。
4. **两条 reviewer 口径因此都成立且互斥**：codex 的旗标形态是 file-path ⇒ 生产路径**不落盘 schema 文件**
   ⇒ reviewer 对 codex 走**严格 JSON 校验面**（`resolveEvalOptimizeReviewSchemaMode('codex') === 'strict-json'`）；
   claude-code 的旗标形态是 inline-schema ⇒ 走**schema 面**（真传 `SpawnOptions.responseSchema`）。
5. **codex 的 model 警告不是失败**：stdout 里 `item.completed` 带 `type:'error'` 但 `severity:'warning'`
   （`Model metadata for 'glm-5.3-flash' not found`）⇒ adapter 的解析层**不上送 error 事件**
   （item 级 error 形状不是事件级 error 形状），回合照样成功。
