# task_227 弱模型工程托底记录 · `stratix-dispatch.py` 透传 idle/output 预算

- **实际模型**：`MiniMax-M3.1-Flash` —— 本会话 harness 自报的模型串（`ANTHROPIC_MODEL=MiniMax-M3.1-Flash`，系统提示亦声明 "You are powered by the model MiniMax-M3.1-Flash"），即本轮**真实执行**所用模型。
- **合同标签 / 预期**：`glm-5.3-flash` —— 环境变量 `CLAUDE_CODE_SUBAGENT_MODEL` / `ANTHROPIC_DEFAULT_{SONNET,OPUS,HAIKU}_MODEL` 全为该串，代表「合同预期由哪一档弱模型承接」。**这不是实际运行模型**，此处如实区分，不编造、不混写。
- **执行者**：拾薪（Claude Code worker · 弱模型工程托底）
- **分支 / worktree**：`autopilot/task-227-dispatch-budgets`（Stratix 分配的独立 worktree：`task-workspaces/task_1796507766876_4/worktree`）
- **基线 commit（范围核算基准）**：`bf85369a` `Merge pull request #77 from stratix-rts/autopilot/task-239-01-navigation-r3`
- **报告时间**：2026-12-06 06:00 CST（系统 `date` 读取，非编造）
- **禁止动作复核**：未 push、未开 PR、未 merge / rebase / amend、未写主检出与其他 worktree、未写 `.long-run-agent/`、未改 MCP / 引擎、未改 `result --wait`（task_240 已合并）、未改 task_207

## 0. 合同要点与实现范围

合同目标：让 `scripts/stratix-dispatch.py` 的 `assign` 能把 `idle_timeout_ms` / `max_output_events` 透传给 MCP 的 `stratix_task_assign`，且**不改变 MCP / 引擎的既有合同**。

本轮写范围严格限定为 3 个文件：

```
scripts/stratix-dispatch.py
scripts/tests/test_stratix_dispatch.py
reports/weak-model/task-227.md
```

## 1. 开工前读码确认的事实

### 1.1 MCP 侧既有合同（`src/stratix-gateway/mcp/tools/task.ts`，只读，未改）

`stratix_task_assign` 的 `inputSchema` 已经接受这两个 **snake_case 顶层字段**，且 `additionalProperties: false`：

```ts
idle_timeout_ms: { type: 'integer', minimum: 0, maximum: MAX_TASK_IDLE_TIMEOUT_MS, ... }
max_output_events: { type: 'integer', minimum: 0, maximum: MAX_TASK_OUTPUT_EVENTS, ... }
```

handler 里的权威门禁与展开逻辑（`task.ts:279-299`）：

- `optionalInteger(args, 'idle_timeout_ms', { min: 0, max: 3_600_000 })` / `optionalInteger(args, 'max_output_events', { min: 0, max: 1_000_000 })`
- **缺省（未传）** → `undefined` → core 落 `null` → 公开默认 `idle_timeout_ms=null` / `max_output_events=null`
- **传 0** → MCP 展开为 `DEFAULT_TASK_IDLE_TIMEOUT_MS`（180000）/ `DEFAULT_TASK_MAX_OUTPUT_EVENTS`（10000）
- **传正整数** → 原样使用

回执 `assignmentReceipt()`（`task.ts:98-100`）本来就回显这两个字段的实际生效值。

**结论：MCP 侧无需任何改动** —— 本轮纯粹是脚本侧的「能不能把这两个参数送过去」。

### 1.2 脚本侧缺口

改动前 `scripts/stratix-dispatch.py` 的 `assign` 分支里，`args` 只硬编码了 `timeout_ms` / `idempotencyKey` 两个可选透传项，**没有任何途径把 idle/output 预算送到 MCP**。`--timeout-ms` 的既有写法（`if a.timeout_ms is not None: args["timeout_ms"] = ...`）即本轮要复用的范式。

## 2. 改动明细

### 2.1 `scripts/stratix-dispatch.py`

| 位置 | 改动 |
|---|---|
| 模块 docstring | 新增 `--idle-timeout-ms` / `--max-output-events` 用法行与「预算参数」语义段：缺省不发送（保持 `null` 公开默认）、0 由 MCP 展开、正整数原样透传、两个上限、脚本不自行展开 0（权威门禁留在 MCP）、非法值零副作用 |
| 常量 | 新增 `MAX_IDLE_TIMEOUT_MS = 3_600_000` / `MAX_OUTPUT_EVENTS = 1_000_000`（与 `task.ts` 的 `MAX_TASK_IDLE_TIMEOUT_MS` / `MAX_TASK_OUTPUT_EVENTS` 对齐） |
| 新增 `budget_int()` | argparse `type=` 校验函数：非整数直接 `ArgumentTypeError` → argparse 以退出码 2 拒收，**发生在 discover 之前** |
| `parser()` | 新增 `--idle-timeout-ms`（`type=budget_int`）与 `--max-output-events`（`type=budget_int`），help 文本写明语义 / 上限 / 0 的默认展开 / 缺省不发送 |
| `main()` 门禁段 | 新增预算参数校验：**放在 `discover()` 之前** —— 负数、超上限、非整数一律 `ap.error()`（退出码 2）；非 `assign` 子命令携带预算参数也拒收（`status` 不需要新参数） |
| `main()` assign 分支 | 构造 `args` 后新增：`if a.idle_timeout_ms is not None: args["idle_timeout_ms"] = ...` / `if a.max_output_events is not None: args["max_output_events"] = ...` —— **只在调用方显式提供时**加入 snake_case 键；0 也原样透传（脚本不展开） |
| `main()` 回执打印 | 回执 JSON 继续**完整打印**（`print_json(out)` 不变）；额外在回执含非 null 值时逐行回显 `idle_timeout_ms: N` / `max_output_events: N`，便于调用方直接读到**实际生效值**（MCP 展开后的真值） |

### 2.2 合同逐条对应

1. **只在显式提供时透传**：两个 argparse 参数默认 `None`，只有 `is not None` 才写入 `args`；缺省时 `args` 里**没有**这两个键，MCP 侧 `optionalInteger` 返回 `undefined` → core 落 `null` → 公开默认 `idle_timeout_ms=null` / `max_output_events=null` 不变。
2. **接受 0 / 拒绝非法值**：
   - 0 合法 → 原样透传（脚本**不**展开；MCP 侧把 idle 0 展开为 180000ms、output 0 展开为 10000 —— 权威门禁留在 MCP）。
   - 非整数 → argparse `type=budget_int` 拒收（退出码 2）。
   - 负数 / `idle > 3600000` / `output > 1000000` → `main()` 里 `ap.error()` 拒收（退出码 2）。
   - 所有拒收都发生在 `discover()` **之前** → 既不占 driver、也不建单、不派活（零副作用）。
3. **回执完整打印 + 实际值可读**：`print_json(out)` 原样保留；新增两行回显实际生效的 `idle_timeout_ms` / `max_output_events`（MCP 回执里是展开后的真值，例如传 0 回显 180000）。help / docstring 写明语义、上限、0 的默认展开。`status` 分支**未新增任何参数**（且携带预算参数会被拒收）。
4. **不越界**：MCP / 引擎零改动；`result --wait`（task_240 已合并）未动；task_207 未动。

## 3. 必测项 → 实现 → 证据对照

| 合同必测 | 实现位置 | 证据 |
|---|---|---|
| 合法自定义值 → MCP args | `main()` assign 分支条件透传 | 单测 `test_assign_passes_custom_budget_values_verbatim` 断言 `args["idle_timeout_ms"] == 90000` / `args["max_output_events"] == 500`，且回执完整打印、实际值可读；真实 CLI E2E 抓到真实 tools/call body 同值 |
| 0 → MCP args 原样 0 | 同上（脚本不展开） | 单测 `test_assign_passes_zero_verbatim_without_expanding_in_script` 断言 `args["idle_timeout_ms"] == 0` / `args["max_output_events"] == 0`；真实 CLI E2E 实测 tools/call body 为 `0` / `0` |
| 缺省 → MCP args 无此键 | `is not None` 判定 | 单测 `test_assign_omits_budget_keys_by_default` 断言 `assertNotIn("idle_timeout_ms", args)` / `assertNotIn("max_output_events", args)`；真实 CLI E2E 实测 tools/call body **不含**这两个键 |
| 非法值 → driver_claim 前 SystemExit，calls=[] | `budget_int` + `main()` 门禁段（在 `discover()` 之前） | 单测 `test_invalid_budget_values_exit_before_any_mcp_call` 覆盖 6 组非法值（负数 ×2、超上限 ×2、非整数 ×2），断言 `SystemExit(code=2)`、`discover.assert_not_called()`、`server.calls == []`、stdout 为空；真实 CLI E2E 7 组非法值全部 exit 2 且服务端记录 0 次调用 |
| 既有 assign / result / status 测试全过 | 未改既有行为路径 | `Ran 20 tests ... OK`（含 14 个既有测试全过）；全量 scripts 目录 `Ran 29 tests ... OK` |

## 4. 真实验证（本机真实执行）

### 4.1 合同指定的验证命令

| 命令 | exit code | 结果 |
|---|---|---|
| `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py` | **0** | `Ran 20 tests` / **OK**（0 failed, 0 error） |
| `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p "test_*.py"`（含 `test_stratix_mem.py`） | **0** | `Ran 29 tests` / **OK**（0 failed, 0 error） |
| `python3 -c "from pathlib import Path; p=Path('scripts/stratix-dispatch.py'); compile(p.read_text(encoding='utf-8'), str(p), 'exec')"` | **0** | 无输出（语法通过；**未使用 `py_compile`**） |
| `git diff --check` | **0** | 无输出（无空白错误） |

### 4.2 真实 CLI E2E（真实 HTTP JSON-RPC MCP 服务 + 真实子进程 CLI）

用 `/tmp/task227-e2e/mock_mcp.py`（**一次性临时脚本，位于仓库外的 `/tmp`，不在写范围内，验证后已 `rm -rf`**）起真实 HTTP MCP 服务（127.0.0.1:7799），把每次 `tools/call` 的工具名与 args 落盘；CLI 以真实子进程方式调用、`STRATIX_MCP_URL` 指向该服务。

**三组合法值（实测服务端收到的 tools/call body）**：

| 场景 | exit | 服务端实际收到的 `stratix_task_assign` args |
|---|---|---|
| 合法自定义值 `--idle-timeout-ms 90000 --max-output-events 500` | **0** | `…"idle_timeout_ms": 90000, "max_output_events": 500}` |
| 0 值 `--idle-timeout-ms 0 --max-output-events 0` | **0** | `…"idle_timeout_ms": 0, "max_output_events": 0}`（脚本未展开，原样 0） |
| 缺省 | **0** | args 中**不含** `idle_timeout_ms` / `max_output_events` 两个键 |

三组均先成功调用 `stratix_driver_claim`（说明合法路径未被门禁误伤）。

**7 组非法值（全部在 discover / driver_claim 之前被拒）**：

| 场景 | exit | stderr 末行 | 服务端调用记录 |
|---|---|---|---|
| `--idle-timeout-ms -1` | **2** | `stratix-dispatch.py: error: --idle-timeout-ms 不能为负数` | **0 次** |
| `--max-output-events -5` | **2** | `error: --max-output-events 不能为负数` | **0 次** |
| `--idle-timeout-ms 3600001` | **2** | `error: --idle-timeout-ms 不能超过 3600000` | **0 次** |
| `--max-output-events 1000001` | **2** | `error: --max-output-events 不能超过 1000000` | **0 次** |
| `--idle-timeout-ms abc` | **2** | `error: argument --idle-timeout-ms: 必须是整数（收到 'abc'）` | **0 次** |
| `--max-output-events 1.5` | **2** | `error: argument --max-output-events: 必须是整数（收到 '1.5'）` | **0 次** |
| `status --idle-timeout-ms 1000` | **2** | `error: --idle-timeout-ms 只适用于 assign` | **0 次** |

7 组的 stdout 全部为空（无任何伪造输出）。

### 4.3 范围与字节码复核

```
$ git diff --stat
 scripts/stratix-dispatch.py            |  66 ++++++++++++++++++-
 scripts/tests/test_stratix_dispatch.py | 117 +++++++++++++++++++++++++++++++++
```

```
$ find . -name '__pycache__' -not -path './node_modules/*' -not -path './.git/*'
./.opencode/skills/ui-ux-pro-max/scripts/__pycache__
```

该 `__pycache__` 在基线 `bf85369a` 中**已存在**（`git ls-tree -r HEAD --name-only | grep pycache` 可验，三个 `.pyc` 全在 base 里），属 base 既有内容、非本次新增、不在本任务授权写范围，**本轮未触碰**。仓库内 `scripts/` 与 `scripts/tests/` 下**没有**新增任何 `__pycache__` / `.pyc`（验证命令全部带 `PYTHONDONTWRITEBYTECODE=1`，语法检查用 `compile()` 而非 `py_compile`）。

## 5. 一次通过率 / 返修 / 越界 / 人工介入

| 项 | 事实 |
|---|---|
| 一次通过 | **是（首轮实现即通过全部必测与既有测试）** —— 本轮**未**经历返修轮次。**但真机（真实 Stratix MCP 服务）联调由父会话执行，本轮结论为「单测 + 真实 mock MCP CLI E2E 层面一次通过，待父复核」，不宣称已在真机验证。** |
| 返修轮数 | **0** |
| 越界次数 | **0**：最终差异只涉及 3 个授权路径；未改 MCP / 引擎、未改 `result --wait`、未改 task_207、未动 base 既有 pycache、未写主检出 / 其他 worktree / `.long-run-agent/` |
| 人工介入 | **0**：无用户交互、无手工改测试期望迁就实现、无「建议手动处理」式甩锅；全部问题在 worktree 内自行定位与解决 |
| 未做项（按合同排除） | 未做真机联调（合同指定由父会话执行）；未派额外角色任务 |

## 6. 文档依据说明

合同未指定 `docs/WEAK-MODEL-EVAL.md`（该文件在当前 worktree 中不存在），且合同把写范围限定为 3 个文件（不含 `docs/`），因此本记录就地落在 `reports/weak-model/task-227.md`，字段与格式对齐仓库既有 `reports/weak-model/task-240.md`（实际模型 / 合同标签区分、一次通过、返修轮数、越界次数、人工介入、每条真实命令的 exit code 与测试数）。

## 7. 遗留与已知边界

- **脚本不展开 0**：传 `--idle-timeout-ms 0` 时脚本原样送 0，由 MCP 展开为 180000ms；传 `--max-output-events 0` 原样送 0，由 MCP 展开为 10000。脚本回显的实际值取自 **MCP 回执**（已展开的真值），因此回显行显示 180000 / 10000 而不是 0 —— 这是真实生效值，不是脚本自行算的。
- **上限取自 MCP 侧常量**：`3600000` / `1000000` 在脚本里以本地常量复刻一份（与 `task.ts` 对齐）。若将来 MCP 侧调整上限，两边会漂移；本轮按合同「不改 MCP / 引擎」未做自动同步机制。
- **非 assign 子命令携带预算参数会被拒收**（退出码 2）：合同要求「status 不需要新参数」，故选择显式拒收而非静默忽略，避免调用方误以为参数已生效。
- **未做真机联调**：真机（真实 Stratix MCP 7724 服务）复验待父会话统一安排 —— 本轮所有结论均基于单测与真实 HTTP mock MCP 的 CLI 端到端验证。
