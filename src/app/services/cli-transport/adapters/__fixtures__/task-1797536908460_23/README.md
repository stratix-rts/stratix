# task-1797536908460_23 fixtures（aider 通道的真机采集）

任务号 task_1797536908460_23（AGENT-COMPAT §8 P1-3：aider 以 generic text/edit Adapter 接入，不抬升能力等级）。

`aider` **不在** `BuiltinAgentKind` 七家词表内 —— 它是 T3 显式接线工厂，能力口径单独声明
（`adapters/aider.ts` 的 `AIDER_ADAPTER_CAPABILITY`），公布面见 `docs/agent-compat-matrix.md` §6 附录，
具名排除登记见 `adapters/capability-registry.ts` 的 `ADAPTER_CAPABILITY_EXCLUSIONS`。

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
| `aider-0.86.2-version.txt` | `real-machine` | 本机 `aider --version`（0.86.2） | aider 版本面 |
| `aider-0.86.2-help.txt` | `real-machine` | 本机 `aider --help`（0.86.2） | aider 旗标面实读（**无任何 JSON Schema 旗标** ⇒ schema=unsupported 的证据） |
| `aider-0.86.2-message-nokey-stdout.txt` | `real-machine` | 本机 `aider --message …`（缺 key）stdout 原文 | 已知坑取证：**缺 key 时仍 exit 0**，诊断落在 stdout |
| `aider-0.86.2-message-nokey-exitcode.txt` | `real-machine` | 同一轮真机执行的退出码（`0`） | 「--message 吞非零退出码」的机器可读证据（adapter 自己认漏） |
| `aider-0.86.2-controlled-json-ack.txt` | `synthesized` | **本仓自造**：按「受控 JSON 回执」形状人工构造的一行（本仓没有任何一条 aider 真机输出是 JSON 形状） | 解析面回归样本（不是实测证据，不进任何能力声明的证据列） |
