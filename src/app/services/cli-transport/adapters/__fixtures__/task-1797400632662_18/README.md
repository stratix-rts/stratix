# task-1797400632662_18 fixtures（七家内置 CLI 的 --version / --help 真机采集）

任务号 task_1797400632662_18（mission_1797400544189_18 R1：能力声明表的证据采集）。

`src/app/services/cli-transport/adapters/capability.ts` 文件头声明：**本机实测的产物（`--version` / `--help` 的真实输出，2026-12-16 采集），一律原样入仓、不改一个字** —— 本目录就是那句话的落地。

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
| `claude-code-2.1.348-help.txt` | `real-machine` | 本机 `claude --help`（2.1.348） | claude 旗标面（--output-format / --json-schema 等） |
| `claude-code-2.1.348-version.txt` | `real-machine` | 本机 `claude --version` | claude 版本面 |
| `codex-0.178.0-exec-help.txt` | `real-machine` | 本机 `codex exec --help`（0.178.0） | codex exec 旗标面（--output-schema / --json） |
| `codex-0.178.0-version.txt` | `real-machine` | 本机 `codex --version` | codex 版本面 |
| `dsh-0.3.0-rc.2-headless-help.txt` | `real-machine` | 本机 `npx @deepseek-ai/dsh --profile headless --help`（0.3.0-rc.2） | dsh headless 旗标面 |
| `dsh-0.3.0-rc.2-version.txt` | `real-machine` | 本机 `npx @deepseek-ai/dsh --version` | dsh 版本面 |
| `kimi-2.10.1-help.txt` | `real-machine` | 本机 `kimi --help`（2.10.1） | kimi 旗标面（--output-format / --session 等） |
| `kimi-2.10.1-version.txt` | `real-machine` | 本机 `kimi --version` | kimi 版本面 |
| `mcode-0.8.3-exec-help.txt` | `real-machine` | 本机 `mcode exec --help`（0.8.3，node 26 通道） | mcode exec 旗标面（--output-schema / --output-format / --session / --continue / --file） |
| `mcode-0.8.3-version.txt` | `real-machine` | 本机 `mcode --version` | mcode 版本面 |
| `openclaw-2026.12.1-agent-help.txt` | `real-machine` | 本机 `openclaw agent --help`（2026.12.1） | openclaw agent 旗标面（--message / --json / --session-id） |
| `openclaw-2026.12.1-version.txt` | `real-machine` | 本机 `openclaw --version` | openclaw 版本面 |
| `opencode-2.5.1-run-help.txt` | `real-machine` | 本机 `opencode run --help`（2.5.1 时代） | opencode run 旗标面（2.5.1 时代） |
| `opencode-2.5.1-version.txt` | `real-machine` | 本机 `opencode --version`（2.5.1 时代） | opencode 版本面（2.5.1 时代；当前声明认 2.6.4） |
