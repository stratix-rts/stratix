# 探测器探针轨迹夹具（task_1798259250707_30）

- 任务：task_1798259250707_30（AGENT-COMPAT §8 P0 第 1–2 条：诊断记录 + 契约 fixtures）
- 采集日期：2026-12-26（本机实测）
- 采集环境：Omarchy Linux，`PATH="$(mise where node@26.14.0)/bin:$PATH"`

## 这些夹具是什么

**探测器（agent-detector）看得见的那几步的原始字节**：`which <binary>` 命中什么路径 +
版本命令回什么 stdout/stderr。每一份探针轨迹是一个 JSONL 文件：

```
第 1 行：{"meta":{...}}      —— 身份与出处（kind / tier / binary / 版本 / 真实性 / 采集日期 / eventSample）
第 2 行起：{"phase":"locate"|"version", "argv":[...], "code":N, "stdout":"...", "stderr":"..."}
```

why 是「探针轨迹」而不是「help 文本」：2026-12-24 两起执行体误识别事故（#224 ——
agent-detector 把 npx 运行器误识别为 dsh 通道）的根因面就是**这几步看得见什么**；
既有夹具装的是执行体机器事件样例（JSONL 回合），看不见探测面 ⇒ 本目录补这一面。

## 逐家清单（探测器名单 13 家全覆盖）

| kind | tier | 版本 | 探测到的启动路径 | 安装来源 | 认证观测 |
|---|---|---|---|---|---|
| claude-code | T1 | 2.1.358 | `~/.local/share/mise/command-wrappers/bin/claude` | mise | indicator-absent |
| codex | T1 | 0.180.0 | `~/.local/share/mise/command-wrappers/bin/codex` | mise | indicator-absent |
| opencode | T1 | 2.6.4 | `~/.local/share/mise/installs/opencode/latest/node_modules/.bin/opencode` | mise | indicator-absent |
| kimi | T1 | 2.11.0 | `~/.local/share/mise/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi` | mise | indicator-absent |
| openclaw | T1 | 2026.12.1 | `~/.openclaw/tmp/agent-cli/openclaw` | other | indicator-absent |
| dsh | T1 | 0.3.0-rc.4 | `~/.local/share/mise/installs/npm-deepseek-ai-dsh/0.3.0-rc.4/node_modules/.bin/dsh` | mise | indicator-absent |
| minimax | T1 | 0.8.3 | `/usr/bin/mise`（启动器；经 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode --version` 取版本） | system-path | indicator-absent |
| gemini | T2 | 0.73.0 | `~/.local/share/mise/installs/gemini-cli/latest/node_modules/.bin/gemini` | mise | no-indicator |
| qwen | T2 | 0.31.1 | `~/.local/share/mise/installs/qwen/latest/node_modules/.bin/qwen` | mise | no-indicator |
| crush | T2 | 1.2.1 | `~/.local/share/mise/installs/crush/latest/crush_1.2.1_Linux_x86_64/crush` | mise | no-indicator |
| aider | T3 | 0.86.2 | `~/.local/bin/aider` | other | no-indicator |
| copilot | T3 | 1.0.129 | `~/.local/share/mise/installs/copilot/latest/copilot` | mise | no-indicator |
| goose | T2 | — | —（`which goose` 未命中：本机未安装） | — | not-installed |

口径：`other` = 路径真实但不属于任何已知托管布局（来源未定）；`no-indicator` = 该 CLI 未登记
可观察的认证指示面（T2/T3 只探测注册）；`not-installed` = 没装 ⇒ 不做认证观测。

## 真实性词表

| 标签 | 含义 |
|---|---|
| `real-machine` | 本机真机命令的原始输出（**一字未改**）。|
| `synthesized` | 合成样例（只进契约测试重放，不许进能力声明的证据列）。|

本目录**零合成样例**。opencode 的版本字节取自更早的真机归档（同为 `real-machine`，出处见清单）。

## 文件清单

| 文件 | 真实性 | 出处 | 用途 |
|------|--------|------|------|
| `claude-code-2.1.358-probe.jsonl` | `real-machine` | 本机 `which claude` + `claude --version`（2026-12-26） | claude-code 的探测轨迹（定位 + 版本两步的原始字节） |
| `claude-code-2.1.358-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读；与轨迹里的 stdout 逐字一致） |
| `claude-code-2.1.358-version-stderr.txt` | `real-machine` | 同一次执行的 stderr 原文（mise 包装器的 tracking-config 告警） | stderr 面留档（成功路径探测器不消费它，但事故复盘要看得见） |
| `codex-0.180.0-probe.jsonl` | `real-machine` | 本机 `which codex` + `codex --version`（2026-12-26） | codex 的探测轨迹 |
| `codex-0.180.0-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `codex-0.180.0-version-stderr.txt` | `real-machine` | 同一次执行的 stderr 原文（mise 包装器告警） | stderr 面留档 |
| `opencode-2.6.4-probe.jsonl` | `real-machine` | 启动路径本机实测（2026-12-26）；版本字节取自既有真机归档 `task-1797632946535_6/opencode-2.6.4-version.txt`（当场复采 `opencode --version` 因 `~/.local/share/opencode/log` 只读 EROFS exit 1） | opencode 的探测轨迹 |
| `opencode-2.6.4-version.txt` | `real-machine` | 既有真机归档 `task-1797632946535_6/opencode-2.6.4-version.txt`（逐字一致） | 版本字节（人可读） |
| `kimi-2.11.0-probe.jsonl` | `real-machine` | 本机 `which kimi` + `kimi --version`（2026-12-26） | kimi 的探测轨迹 |
| `kimi-2.11.0-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `openclaw-2026.12.1-probe.jsonl` | `real-machine` | 本机 `which openclaw` + `openclaw --version`（2026-12-26） | openclaw 的探测轨迹（启动路径在 `~/.openclaw/tmp` ⇒ 安装来源 other） |
| `openclaw-2026.12.1-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `dsh-0.3.0-rc.4-probe.jsonl` | `real-machine` | 本机 `which dsh` + `dsh --version`（2026-12-26，**本地快路径**命中 ⇒ 跳过 npx 包探针） | dsh 的探测轨迹（双通道的本地支） |
| `dsh-0.3.0-rc.4-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `minimax-0.8.3-probe.jsonl` | `real-machine` | 启动路径本机实测（`which mise`）；版本字节取自本机 npx 缓存里 mcode 的自报 0.8.3（与既有归档 `mcode-0.8.3-version.txt` 逐字一致）；当场实跑完整 argv 冷缓存拉包 exit 124（探测器注释记载的「首次探测可能超 10s ⇒ 报 timeout」） | minimax 的探测轨迹（启动器 = mise） |
| `minimax-0.8.3-version.txt` | `real-machine` | 本机 npx 缓存里的 mcode 自报（与既有归档 `task-1797400632662_18/mcode-0.8.3-version.txt` 逐字一致） | 版本字节（人可读） |
| `gemini-0.73.0-probe.jsonl` | `real-machine` | 本机 `which gemini` + `gemini --version`（2026-12-26） | gemini 的探测轨迹（T2：只探测注册） |
| `gemini-0.73.0-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `qwen-0.31.1-probe.jsonl` | `real-machine` | 本机 `which qwen` + `qwen --version`（2026-12-26） | qwen 的探测轨迹（T2：只探测注册） |
| `qwen-0.31.1-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `crush-1.2.1-probe.jsonl` | `real-machine` | 本机 `which crush` + `crush --version`（2026-12-26，自报文案「crush version v1.2.1」） | crush 的探测轨迹（T2：只探测注册） |
| `crush-1.2.1-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `aider-0.86.2-probe.jsonl` | `real-machine` | 本机 `which aider` + `aider --version`（2026-12-26，启动路径在 `~/.local/bin` ⇒ 安装来源 other） | aider 的探测轨迹（T3：只探测注册） |
| `aider-0.86.2-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `copilot-1.0.129-probe.jsonl` | `real-machine` | 本机 `which copilot` + `copilot --version`（2026-12-26，stdout 两行：版本行 + update 提示行） | copilot 的探测轨迹（T3：只探测注册） |
| `copilot-1.0.129-version.txt` | `real-machine` | 同一次执行的 stdout 原文 | 版本字节（人可读） |
| `goose-probe.jsonl` | `real-machine` | 本机 `which goose` 未命中（exit 1，本机未安装 goose） | goose 的「未安装」契约样本（not-installed / launchPath=null / 两阶段 skipped） |

## 机器事件（JSONL）样例的指向

`meta.eventSample` 指向该执行体**固定版本的机器事件样例**（既有目录，已在本仓）：
T1 七家均有；T2/T3 五家为 `null`（未接 adapter ⇒ 无机器事件样例，**不编造**）。

## 谁消费这些夹具

- `src/app/__tests__/agent-detector-fixture-contract.test.ts` —— 逐家把轨迹喂进**真实探测器**
  （`detectAgentRecord`），断言 launch path / 安装来源 / 版本 / auth status / probe diagnostics
  五个诊断字段与逐阶段记账；**不 mock 探针内部**（只注入命令执行器与认证存在性判定器）。
- `src/app/__tests__/cli-transport-compat-contract-p0.test.ts`（仓内既有守卫）—— 本目录的
  「文件清单」真实性标注由它逐个校验。
