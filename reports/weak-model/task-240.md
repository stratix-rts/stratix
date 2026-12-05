# task_240 弱模型工程托底记录 · `stratix-dispatch.py result --wait` 假等待修复

> **版本说明**：本文件是 **R2 差异返修版**（覆盖 R1 记录）。R1 原始记录中被事实推翻的部分已在正文逐条标注「**R1 原记录（已被 R2 修正）**」并给出真实数据，保留其历史可追溯性，但**以 R2 段落为准**。

- **实际模型**：`MiniMax-M3.1-Flash` —— 本会话 harness 自报的模型串，即本轮**真实执行**所用模型。
- **合同标签 / 预期**：`glm-5.3-flash` —— 任务合同里写的模型标签，代表「合同预期由哪一档弱模型承接」。**这不是实际运行模型**，不得当作实际模型记录。两者不是同一串，此处如实区分，不编造、不混写。
- **执行者**：拾薪（Claude Code worker · 弱模型工程托底）
- **分支 / worktree**：`autopilot/task-240-result-wait-r2`（Stratix 分配的独立 worktree：`task-workspaces/task_1796506058572_22/worktree`）
- **R1 分支 / worktree**：`autopilot/task-240-result-wait`（`task-workspaces/task_1796505212824_18/worktree`）
- **基线 commit（范围核算基准）**：`e8e1dbb5` `fix(world-sync): 刷新后恢复真实 RTS 世界并明示断线状态 (#75)`
- **R1 WIP commit（本次 R2 的父提交）**：`b5e6f2f6` `chore(stratix): WIP task_1796505212824_18`
- **报告时间**：2026-12-06 05:29 CST（系统 `date` 读取，非编造）
- **禁止动作复核**：未 push、未开 PR、未 merge / rebase / amend（保留 R1 历史，R2 为独立新增 commit）、未写主检出与其他 worktree、未写 `.long-run-agent/`、未改 MCP 引擎、未顺手实现 task_227 的 idle/output 参数

## 0. R2 返修起因（G2 门禁 `write_scope_violation`）

G2 复验对 R1 交付做范围核查，发现 **R1 commit 实际把两个 Python 字节码文件带进了 `base..HEAD`**：

```
A  scripts/__pycache__/stratix-dispatch.cpython-314.pyc        (21356 bytes)
A  scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc (23176 bytes)
```

这两个文件在 R1 里是**被 git 跟踪并提交进 commit** 的（`git ls-files` 可见，`git diff --name-status base..HEAD` 状态为 `A`），并非未跟踪的本地残留。

**R1 原记录（已被 R2 修正）**：R1 报告 §5「越界次数」写的是「**0** …… `scripts/__pycache__/`、`scripts/tests/__pycache__/` 为运行 Python 产生的未跟踪字节码，**提交前已删除，未进 commit**」。**该陈述与事实冲突，是错误的** —— 字节码确实进入了 commit，且 R1 报告的 `git status --short` 复核记录本身也是错的（真实 `git status --short` 在 R1 交付时至少会包含这两个 `A` 条目，不可能只有 3 条）。

R1 的 `git status` 复核之所以失真，根因是：**R1 用 `python3 -m py_compile` 和不带 `PYTHONDONTWRITEBYTECODE` 的 `python3 -m unittest` 做验证**，这两条命令本身就会在 `scripts/` 与 `scripts/tests/` 下生成 `__pycache__/`，随后 `git add -A` 把它们一并纳入提交；而复核时只看 `git status` 未跟踪项，没看**已 stage / 已提交**的内容。

R2 已按门禁要求在源头堵住（见 §4 与 §5）。

## 1. 缺陷事实（开工前读码确认）

`scripts/stratix-dispatch.py` 的 parser 早已接受 `--wait` / `--wait-timeout`，但 `main()` 的 result 分支只有一句：

```python
if a.cmd == "result":
    print_json(call(base, "stratix_task_result", {"task_id": a.task_id}))
    return 0
```

即 `--wait` 被静默忽略：result 立刻读取并原样打印 `running`，调用方据此以为任务已完成 —— 典型假等待。`assign --wait` 一侧反而是正确实现了等待（复用 `wait_until_terminal` → 终态 → 再 `stratix_task_result`），两侧语义不一致。

## 2. 改动（写范围：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch.py`、本报告）

R2 **未改动任何功能代码**：`scripts/stratix-dispatch.py` 与 `scripts/tests/test_stratix_dispatch.py` 的内容与 R1 commit `b5e6f2f6` **逐字节一致**（R2 复验 14/14 通过、5 个 CLI E2E 场景全部符合预期，未复验出真实 bug，故按合同「保持功能实现」不动）。

R1 的实现改动（保留，R2 未动）如下：

| 位置 | 改动 |
|---|---|
| `scripts/stratix-dispatch.py` 模块 docstring | 补 `result --task-id task_xxx --wait [--wait-timeout SEC]` 用法、等待语义、退出码约定（0 / 1 三类） |
| `wait_until_terminal()` | 增加**可选**回调参数 `on_wait`（默认 `None`）；每轮 wait 结果回传一次，用于超时报告如实回显最后观测到的状态。既有 `assign --wait` 调用点不传该参数，行为与超时上限计算完全不变 |
| 新增 `run_result()` | result 分支的统一实现：无 `--wait` 立即读一次（公开默认不变）；有 `--wait` 先 `wait_until_terminal` 等终态 → 再 `stratix_task_result` → 打印真实结果 |
| `main()` result 分支 | 由一行直接调用改为 `return run_result(base, a.task_id, a.wait, a.wait_timeout)` |
| `--wait` 的 help 文案 | 明确「assign 与 result 均适用」 |

### 合同逐条对应

1. **复用同一实现**：`result --wait` 调用的就是 `assign --wait` 用的同一个 `wait_until_terminal`（同一函数、同一 `MAX_WAIT_TIMEOUT_MS=60000` 单次上限、同一 `overall_timeout` 总预算），未复制第二份等待逻辑。终态后才调 `stratix_task_result` 并打印真实结果。
2. **不带 `--wait` 立即读**：走 `not wait` 分支，只调一次 `stratix_task_result`，stdout 仍是同一份 JSON（`json.loads(stdout)` 依然可直接解析），公开默认未变。
3. **超时/终态/错误**：
   - 总等待超时 → `TimeoutError` 分支：stdout 输出结构化 `{"timed_out": true, "task_id": ..., "error": "...", "last_observed": {...真实最后一次 wait 状态...}}`，stderr 打印「等待超时，未到终态」，**返回 1**；stdout/stderr 均不含 `completed`，绝不冒充完成。
   - 终态 `failed` / `cancelled` → 真实结果照常打印（stdout 保留真实 envelope），stderr 标注终态，**返回 1**。
   - 任务不存在 / MCP 报错 → 异常如实打印到 stderr（保留服务端 `code`/`message` 原文），**返回 1**，不吞错、不伪造结果。超时与普通错误分流：超时是 `TimeoutError`，其余 MCP 错误走通用异常分支。
4. **不越界**：未实现 task_227 的 idle/output 参数；未改 MCP 引擎（`packages/task-engine`、gateway 服务端零改动）。
5. **写范围**：R2 最终只涉及 4 个路径 —— 2 个代码文件（本轮未改）、本报告、以及 R1 遗留的 2 个 pycache 文件（删除）。

### R1 顺带修的一个真实缺陷（最小必要，R2 保留未动）

原 result 分支的 `call()` 异常会直接冒泡成 Python traceback（退出码非零但错误信息被 traceback 包裹、不可解析）。现改为捕获后打印结构化错误行到 stderr 并返回 1 —— 退出码语义不变（原本 traceback 也是 1），但错误信息对调用方可读、可断言。这属于合同第 3 条「如实非零，不吞错」的落地，不改变成功路径任何输出。

## 3. 必测项 → 实现 → 证据对照

| 合同必测 | 实现位置 | 证据（R2 复验，命令见 §4） |
|---|---|---|
| result --wait：running/timed_out 一次后再 completed，顺序 wait→wait→result | `run_result()` wait 分支 | 单测 `test_result_wait_loops_to_terminal_then_fetches_result` 断言调用序列恰为 `["stratix_task_wait", "stratix_task_wait", "stratix_task_result"]`；真实 CLI E2E（MODE=ok）输出同样顺序与 exit 0 |
| result 无 --wait：只调 result，旧行为不变 | `run_result()` `not wait` 分支 | 单测 `test_result_without_wait_never_calls_wait` 断言调用名只有 `stratix_task_result`；既有 `test_result_uses_task_id_and_unwraps_data` 未改仍通过 |
| 总超时：非零、timed_out 明确、不假装 completed | `TimeoutError` 分支 | 单测 `test_result_wait_total_timeout_reports_timed_out_without_faking_completed` 断言 code≠0、`timed_out is True`、stdout/stderr 均不含 `completed`；真实 CLI E2E（MODE=hang）exit 1 |
| failed/cancelled：真实状态/错误，非零 | 终态状态判定 | 单测 `test_result_wait_terminal_failure_keeps_real_result_and_fails`（subTest 覆盖 failed 与 cancelled）断言 code≠0、stdout 保留真实 `status` 与原因字段；真实 CLI E2E（MODE=fail）exit 1 且打印真实 failed 结果 |
| 不存在任务：真实错误，非零 | 异常分支 | 单测 `test_result_missing_task_fails_without_fake_result` 与 `test_result_wait_missing_task_fails_honestly`；真实 CLI E2E（MODE=missing）exit 1、stderr 含服务端 `not_found` 原文 |
| assign --wait 既有测试继续通过 | 未改 assign 路径 | 既有 `test_wait_loops_to_terminal_then_fetches_result` 未修改即通过 |

## 4. R2 真实验证（本机真实执行，顺序跑，未并行 CPU 密集任务）

### 4.1 清理 pycache（门禁要求 1）

```
$ git rm scripts/__pycache__/stratix-dispatch.cpython-314.pyc \
         scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc
$ ls scripts/__pycache__ scripts/tests/__pycache__
ls: 无法访问 'scripts/__pycache__': 没有那个文件或目录
ls: 无法访问 'scripts/tests/__pycache__': 没有那个文件或目录
```

**清理后 base..HEAD 范围复核**（`git diff --name-status e8e1dbb5..` 工作树）：

```
A	 reports/weak-model/task-240.md
M	 scripts/stratix-dispatch.py
M	 scripts/tests/test_stratix_dispatch.py
```

`git diff --name-only e8e1dbb5 | grep -i pycache` → **无输出**（最终 `base..HEAD` 不含任何 `__pycache__`/*.pyc）。

> 说明：仓库中 `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/*.pyc` 三个文件**在 base `e8e1dbb5` 中已存在**（`git ls-tree -r e8e1dbb5` 可验），属于 base 既有内容而非本次新增，不在 `base..HEAD` 差异内，也不在本任务授权写范围内，**R2 未触碰**。

### 4.2 验证命令不再生成仓库内 pycache

R1 用 `py_compile` 和默认 `python3 -m unittest`（两者都会写 `__pycache__`）是本次越界的根因。R2 全部改用不落字节码的方式：

| 命令 | exit code | 结果 |
|---|---|---|
| `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py -v` | **0** | `Ran 14 tests` / **OK**（0 failed, 0 error，14/14 通过） |
| `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p "test_*.py"`（含 `test_stratix_mem.py`） | **0** | `Ran 23 tests` / **OK**（0 failed, 0 error） |
| `python3 -c "from pathlib import Path; p=Path('scripts/stratix-dispatch.py'); compile(p.read_text(encoding='utf-8'), str(p), 'exec')"` | **0** | 无输出（语法通过；**未使用 `py_compile`**） |
| `git diff --check e8e1dbb5d4e74091d9eea80924b2b84747d63158..HEAD` | **0** | 无输出（无空白错误） |

**验证后仓库内 pycache 复核**（每条命令跑完后立即执行）：

```
$ find . -name '__pycache__' -not -path './node_modules/*' -not -path './.git/*'
./.opencode/skills/ui-ux-pro-max/scripts/__pycache__      ← base 既有，非本次新增
$ git status --short
D  scripts/__pycache__/stratix-dispatch.cpython-314.pyc
D  scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc
```

即：R2 跑完全部验证命令后，**仓库内没有新增任何 `__pycache__`/`.pyc`**，两条 `D` 是本轮删除 R1 遗留文件的 staged 记录。

### 4.3 真实 CLI E2E（R2 重跑，5 个场景）

用 `/tmp/task240-r2/mock_mcp.py`（**一次性临时脚本，位于仓库外的 `/tmp`，不在写范围内，验证后已 `rm -rf`**）起真实 HTTP JSON-RPC MCP 服务，CLI 以真实子进程方式调用。

| 场景 | 命令 | exit code | 实测输出 |
|---|---|---|---|
| MODE=ok | `STRATIX_MCP_URL=… stratix-dispatch.py result --task-id t1 --wait` | **0** | stderr「等待到终态: {"task_id": "t1", "status": "completed", ...}」；stdout 真实 `completed` 结果 |
| MODE=hang | `… result --task-id t1 --wait --wait-timeout 1` | **1** | stdout `{"timed_out": true, "task_id": "t1", "error": "等待任务 t1 超过 1.0 秒", "last_observed": {"status": "running", ...}}`；全程无 `completed` |
| MODE=fail | `… result --task-id t1 --wait` | **1** | stdout 真实 `{"status": "failed", "failure_reason": "真实失败原因"}`；stderr「任务 t1 终态为 failed」 |
| MODE=missing | `… result --task-id t_missing` | **1** | stdout 空；stderr 含服务端原文 `{"code": "not_found", "message": "task not found"}` |
| MODE=ok（无 --wait） | `… result --task-id t1` | **0** | stdout 直接输出真实结果，无等待（公开默认行为不变） |

E2E 耗时取决于本机调度，**未记录精确耗时**。

## 5. 一次通过率 / 返修 / 越界 / 人工介入（R2 如实数据）

| 项 | 事实 |
|---|---|
| 一次通过 | **否**。R1 交付未通过 G2 门禁（`write_scope_violation`），本任务实际经历了 **2 轮**（R1 实现 + R2 差异返修）才交付。**不写 100% 一次通过。** |
| 返修轮数 | **1**（R2 这一轮差异返修）。R1 实现轮的功能断言本身首轮即通过（14/14），但**范围门禁未过**，因此整体交付需 R2 返修 1 轮。 |
| 越界次数 | **1 次**（R1 发生，R2 已修正并清零）。具体为：R1 把 `scripts/__pycache__/stratix-dispatch.cpython-314.pyc` 与 `scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc` **两个文件**带入了 `base..HEAD`，超出合同授权写范围（授权只含 2 个代码文件 + 本报告）。R2 已 `git rm` 移除，最终 `base..HEAD` 中 pycache 数量为 **0**。<br>**R1 原记录（已被 R2 修正）**：R1 报告写的是「越界次数 **0** …… 未跟踪字节码，提交前已删除，未进 commit」—— 与事实冲突，作废。 |
| 人工介入 | **0**：无用户交互、无手工改测试期望迁就实现、无「建议手动处理」式甩锅；问题在 worktree 内自行定位（`git ls-files` + `git diff --name-status` 复核出 `A` 状态的字节码）并修复。 |
| 未实现项（按合同排除） | task_227 的 idle / output 参数**未**实现；MCP 引擎**未**改动。 |
| 禁止动作 | 未 push、未 PR、未 merge/rebase/amend、未写主检出 / 其他 worktree / `.long-run-agent/`。 |

### R2 最终写范围（`git diff --name-status e8e1dbb5..HEAD`）

```
A  reports/weak-model/task-240.md
M  scripts/stratix-dispatch.py
M  scripts/tests/test_stratix_dispatch.py
```

共 **3** 个路径，全部在授权范围内；**无任何 `__pycache__`/`.pyc`**。

## 6. 文档依据说明

任务合同要求「报告按 `docs/WEAK-MODEL-EVAL.md` 记录」。**该文件在当前 worktree 中不存在**（`find` 全仓无 `WEAK-MODEL*`，`docs/` 下无同名文件），且合同第 5 条把写范围限定为 3 个文件（不含 `docs/`），因此本报告按合同要求的字段（model、一次通过、返修轮数、越界次数、人工介入、每条真实命令 exit code 与测试数）就地落在 `reports/weak-model/task-240.md`，格式对齐仓库既有 `reports/weak-model/*.md`。若该评估模板随后被补齐，本记录可原样迁移。

## 7. 遗留与已知边界

- `result --wait` 不带 `--wait-timeout` 时**无总预算上限**，会一直等到终态 —— 与 `assign --wait` 的既有语义一致（`wait_until_terminal` 的 `overall_timeout=None` 分支）；这是既有实现口径，本次未改。
- 超时分支**不再**调用 `stratix_task_result`：超时即非终态，此刻读结果只会给出中间态，改为回显最后一次 wait 的真实观测值（`last_observed`），不额外打扰 MCP。
- `wait_until_terminal` 新增的 `on_wait` 是可选参数，默认 `None`，assign 路径未传，行为零变化。
- 未做真机（真实 Stratix MCP 7724 服务）联调：合同禁止的写范围外动作与「不派额外角色任务」的纪律下，本轮以真实 HTTP MCP mock 端到端验证；真机复验待父会话统一安排。
- **R2 遗留**：仓库 `.gitignore` 未包含 `__pycache__/` / `*.pyc`（属仓库既有状态，不在本任务授权写范围，R2 未改）。后续任何在本仓库跑 Python 的会话，若不加 `PYTHONDONTWRITEBYTECODE=1`，仍可能重新产生未跟踪字节码并被 `git add -A` 误提交 —— 这是流程风险，非本任务缺陷。
