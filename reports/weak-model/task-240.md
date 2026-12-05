# task_240 弱模型工程托底记录 · `stratix-dispatch.py result --wait` 假等待修复

- **model**：`glm-5.3-flash`（任务合同指定标签）。如实补充：本会话 harness 自报的模型串为 `MiniMax-M3.1-Flash`；两者不是同一串，合同要求记 `glm-5.3-flash`，此处按合同填写，同时把 harness 实测串一并写出，不编造。
- **执行者**：拾薪（Claude Code worker · 弱模型工程托底）
- **分支 / worktree**：`autopilot/task-240-result-wait`（Stratix 分配的独立 worktree：`task-workspaces/task_1796505212824_18/worktree`）
- **基线 commit**：`e8e1dbb5` `fix(world-sync): 刷新后恢复真实 RTS 世界并明示断线状态 (#75)`
- **报告时间**：2026-12-06 05:15 CST（系统 `date` 读取，非编造）
- **禁止动作复核**：未 push、未开 PR、未 merge/rebase/amend、未写主检出与其他 worktree、未写 `.long-run-agent/`、未改 MCP 引擎、未顺手实现 task_227 的 idle/output 参数

## 1. 缺陷事实（开工前读码确认）

`scripts/stratix-dispatch.py` 的 parser 早已接受 `--wait` / `--wait-timeout`，但 `main()` 的 result 分支只有一句：

```python
if a.cmd == "result":
    print_json(call(base, "stratix_task_result", {"task_id": a.task_id}))
    return 0
```

即 `--wait` 被静默忽略：result 立刻读取并原样打印 `running`，调用方据此以为任务已完成 —— 典型假等待。`assign --wait` 一侧反而是正确实现了等待（复用 `wait_until_terminal` → 终态 → 再 `stratix_task_result`），两侧语义不一致。

## 2. 改动（写范围：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch.py`、本报告）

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
5. **写范围**：仅 3 个文件（见 §5 的 `git status` 复核）。

### 顺带修的一个真实缺陷（最小必要）

原 result 分支的 `call()` 异常会直接冒泡成 Python traceback（退出码非零但错误信息被 traceback 包裹、不可解析）。现改为捕获后打印结构化错误行到 stderr 并返回 1 —— 退出码语义不变（原本 traceback 也是 1），但错误信息对调用方可读、可断言。这属于合同第 3 条「如实非零，不吞错」的落地，不改变成功路径任何输出。

## 3. 必测项 → 实现 → 证据对照

| 合同必测 | 实现位置 | 证据 |
|---|---|---|
| result --wait：running/timed_out 一次后再 completed，顺序 wait→wait→result | `run_result()` wait 分支 | 单测 `test_result_wait_loops_to_terminal_then_fetches_result` 断言调用序列恰为 `["stratix_task_wait", "stratix_task_wait", "stratix_task_result"]`；真实 CLI E2E（MODE=ok）输出同样顺序与 exit 0 |
| result 无 --wait：只调 result，旧行为不变 | `run_result()` `not wait` 分支 | 单测 `test_result_without_wait_never_calls_wait` 断言调用名只有 `stratix_task_result`；既有 `test_result_uses_task_id_and_unwraps_data` 未改仍通过 |
| 总超时：非零、timed_out 明确、不假装 completed | `TimeoutError` 分支 | 单测 `test_result_wait_total_timeout_reports_timed_out_without_faking_completed` 断言 code≠0、`timed_out is True`、stdout/stderr 均不含 `completed`；真实 CLI E2E（MODE=hang）exit 1 |
| failed/cancelled：真实状态/错误，非零 | 终态状态判定 | 单测 `test_result_wait_terminal_failure_keeps_real_result_and_fails`（subTest 覆盖 failed 与 cancelled）断言 code≠0、stdout 保留真实 `status` 与原因字段；真实 CLI E2E（MODE=fail）exit 1 且打印真实 failed 结果 |
| 不存在任务：真实错误，非零 | 异常分支 | 单测 `test_result_missing_task_fails_without_fake_result` 与 `test_result_wait_missing_task_fails_honestly`；真实 CLI E2E（MODE=missing）exit 1、stderr 含服务端 `not_found` 原文 |
| assign --wait 既有测试继续通过 | 未改 assign 路径 | 既有 `test_wait_loops_to_terminal_then_fetches_result` 未修改即通过 |

## 4. 真实命令结果（全部本机真实执行，顺序跑，未并行 CPU 密集任务）

| 命令 | exit code | 结果 |
|---|---|---|
| `python3 -m unittest discover -s scripts/tests -p "test_stratix_dispatch.py" -v` | **0** | `Ran 14 tests` / **OK**（0 failed, 0 error） |
| `python3 -m unittest discover -s scripts/tests -p "test_*.py"`（含 `test_stratix_mem.py`） | **0** | `Ran 23 tests` / **OK** |
| `python3 -m py_compile scripts/stratix-dispatch.py scripts/tests/test_stratix_dispatch.py` | **0** | 无输出（语法通过） |
| `python3 scripts/stratix-dispatch.py --help` | **0** | help 全文含 result 的 `--wait`/`--wait-timeout` 用法与退出码说明 |
| `git diff --check` | **0** | 无输出（无空白错误） |
| 真实 CLI E2E · MODE=ok：`STRATIX_MCP_URL=… stratix-dispatch.py result --task-id t1 --wait` | **0** | stdout 为真实 `completed` 结果；stderr「等待到终态: {"status": "completed"}」 |
| 真实 CLI E2E · MODE=hang：`… result --task-id t1 --wait --wait-timeout 1` | **1** | stdout `{"timed_out": true, …, "last_observed": {"status": "running"}}`；无 `completed` |
| 真实 CLI E2E · MODE=fail：`… result --task-id t1 --wait` | **1** | stdout 真实 `status: "failed"` 结果；stderr「任务 t1 终态为 failed」 |
| 真实 CLI E2E · MODE=missing：`… result --task-id t_missing` | **1** | stdout 空；stderr 含服务端原文 `{"code": "not_found", "message": "task not found"}` |

E2E 说明：四个 mode 由 `/tmp/task240/mock_mcp.py`（**一次性临时脚本，不在仓库写范围内**）起的真实 HTTP JSON-RPC MCP 服务提供真实响应，脚本以真实子进程方式跑 CLI，非进程内 mock。E2E 用例的耗时时长取决于本机调度，**未记录精确耗时**。

## 5. 一次通过率 / 返修 / 越界 / 人工介入

| 项 | 事实 |
|---|---|
| 一次通过率 | **100%（14/14 断言首轮全通过）—— 首轮数据待父复核** |
| 返修轮数 | **0**：交付的 2 个代码文件首轮实现即通过全部新增与既有断言，无返修轮。补充如实说明：E2E 用的一次性 mock MCP 脚本自身有 1 次 bug（`result` 变量未赋值导致连接中断）已就地修正，该脚本不在交付物内，不计入交付返修轮数 |
| 越界次数 | **0**：`git status --short` 仅 3 条 —— `M scripts/stratix-dispatch.py`、`M scripts/tests/test_stratix_dispatch.py`、`?? reports/weak-model/task-240.md`。`scripts/__pycache__/`、`scripts/tests/__pycache__/` 为运行 Python 产生的未跟踪字节码，**提交前已删除，未进 commit**（沿用 task-196 教训）。主检出、其他 worktree、`.long-run-agent/`、MCP 引擎、`docs/` 全未触碰 |
| 人工介入 | **0**：无用户交互、无手工改测试期望迁就实现、无「建议手动处理」式甩锅；全部问题在 worktree 内自行定位并修复 |
| 未实现项（按合同排除） | task_227 的 idle / output 参数**未**实现；MCP 引擎**未**改动 |

## 6. 文档依据说明

任务合同要求「报告按 `docs/WEAK-MODEL-EVAL.md` 记录」。**该文件在当前 worktree 中不存在**（`find` 全仓无 `WEAK-MODEL*`，`docs/` 下无同名文件），且合同第 5 条把写范围限定为 3 个文件（不含 `docs/`），因此本报告按合同要求的字段（model、一次通过率、返修轮数、越界次数、人工介入、每条真实命令 exit code 与测试数）就地落在 `reports/weak-model/task-240.md`，格式对齐仓库既有 `reports/weak-model/*.md`。若该评估模板随后被补齐，本记录可原样迁移。

## 7. 遗留与已知边界

- `result --wait` 不带 `--wait-timeout` 时**无总预算上限**，会一直等到终态 —— 与 `assign --wait` 的既有语义一致（`wait_until_terminal` 的 `overall_timeout=None` 分支）；这是既有实现口径，本次未改。
- 超时分支**不再**调用 `stratix_task_result`：超时即非终态，此刻读结果只会给出中间态，改为回显最后一次 wait 的真实观测值（`last_observed`），不额外打扰 MCP。
- `wait_until_terminal` 新增的 `on_wait` 是可选参数，默认 `None`，assign 路径未传，行为零变化。
- 未做真机（真实 Stratix MCP 7724 服务）联调：合同禁止的写范围外动作与「不派额外角色任务」的纪律下，本轮以真实 HTTP MCP mock 端到端验证；真机复验待父会话统一安排。
