# mission-1796622577507-9 fixtures（配额耗尽 / 上游 429 的取证面）

任务号 mission_1796622577507_9（B 半：CC 重试通知去 Claude Code 转写取证，配额耗尽首个重试通知即终局）。
本目录三份都是**真机事故现场**的原始输出。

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
| `claude-code-2.1.337-token-plan-exhausted.jsonl` | `real-machine` | 本机真机 claude Code 会话 JSONL（首行 api-request 事件 + 助手消息轮） | 配额耗尽后的通知改写取证面（父子轮由 parentUuid 串起） |
| `dsh-0.2.2-rc.5-upstream-429.jsonl` | `real-machine` | 本机真机 dsh 0.2.2-rc.5（npx 运行器）一轮 headless 运行的 NDJSON | 上游 429 归一为 error{rate_limited} 的事件面 |
| `dsh-0.2.2-rc.5-upstream-429-stderr.txt` | `real-machine` | 同一轮真机执行的 stderr 原文 | 上游 429 原文文案（RATE_LIMIT: 429: …） |
