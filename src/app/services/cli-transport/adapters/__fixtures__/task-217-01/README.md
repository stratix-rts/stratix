# task-217-01 fixtures（真机探测归档）

任务号 task_217_01（Agent 兼容②a：MCP / REST 能力合同的真机取证）。

本目录是 manifest 证据表 `reports/agent-compat/task-217-01/probe.json` 的**同批真机归档** ——
claude / kimi / mcode 的原始输出。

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

| 文件 | 真实性 | 出处 | 用途 |
|------|--------|------|------|
| `claude-stream-json-2.1.337-glm-5.3-flash.jsonl` | `real-machine` | 本机真机 `claude -p --output-format stream-json --verbose`（2.1.337，模型 glm-5.3-flash） | claude 机器事件面（system/init → thinking → assistant → result） |
| `claude-result-json-2.1.337-glm-5.3-flash.json` | `real-machine` | 本机真机同轮的 result 信封 | claude 终局输出（result envelope） |
| `kimi-stream-json-2.9.0.jsonl` | `real-machine` | 本机真机 `kimi --output-format stream-json`（2.9.0） | kimi 机器事件面（system.version → assistant → session.resume_hint） |
| `kimi-text-stderr-2.9.0.txt` | `real-machine` | 本机真机 `kimi` 纯文本模式（2.9.0）stderr 原文 | kimi 文本兼容面 + 「To resume this session: kimi -r <id>」会话线索 |
| `kimi-text-stdout-2.9.0.txt` | `real-machine` | 同一轮真机执行的 stdout 原文 | kimi 文本兼容面的正文 |
| `kimi-error-invalid-model-2.9.0.txt` | `real-machine` | 本机真机 `kimi` 非法别名启动（2.9.0） | 模型归属负向对照（K4） |
| `mcode-exec-nocredentials-0.8.3.txt` | `real-machine` | 本机真机 `mcode exec` 无凭据（0.8.3） | MiniMax 认证 blocked 的实测依据（exit 3） |
| `mmx-nocredentials-1.0.31.json` | `real-machine` | 本机真机 `mmx` 无凭据（1.0.31） | mmx 通道的认证负向取证 |
