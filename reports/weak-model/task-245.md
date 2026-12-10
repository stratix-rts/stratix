# task_245 —— 调度脚本双副本漂移：单一执行真相（弱模型工程托底验证报告）

## 执行事实

| 项 | 值 |
|---|---|
| 任务 | `task_245：调度脚本双副本漂移：单一执行真相` |
| 角色 / Harness | 观澜（Lv.1） / claude-code |
| 实际模型（会话环境自报） | **MiniMax-M3.1-Flash**（会话环境自报 "You are powered by the model MiniMax-M3.1-Flash"；不编造模型名） |
| 一次通过 | **否** —— 首轮**不是**一次通过：首轮 WIP `df17ba1e`（代码提交 `02692842`）代码与合同验收命令都过了（31 tests OK），但**把 4 个 Python 缓存文件带进了 WIP**，被 G2 判 `write_scope_violation` 拒绝 |
| 返修轮数 | **1**（本轮 = 父带差异返修第 1 次；范围仅限"清理 4 个缓存越界 + 修正本报告事实"，**不重写功能**） |
| 越界次数 | **1**（首轮越界：4 个 `__pycache__/*.pyc` 生成物被 `git add` 进 WIP `df17ba1e`；本轮已用 `git rm` 精确删除，且本轮全部 Python 命令加 `PYTHONDONTWRITEBYTECODE=1`，跑完后工作区**不再出现任何 `__pycache__`**。除这 4 个缓存外：新增 wrapper、wrapper 测试、本报告，**未改** `scripts/stratix-dispatch.py`、**未改**任何现有脚本/文档、**未改** `.gitignore`、**未改**全局配置、**未写**主检出、**未写** `stratix-docs`、**未 push / PR / merge**） |
| 人工介入 | **0** |
| 工作位置 | worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796532556952_23/worktree`，分支 `autopilot/task-245-dispatch-wrapper-r2`，父带基线 `df17ba1ecd43932181290492df8e23ae6f518f02`（首轮 WIP；其父 `02692842` 为代码提交） |
| 报告时间戳来源 | 真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T04:50:22Z`（本地 CST 2026-12-06 12:50:22）；首轮报告时间戳 `2026-12-06T04:45:38Z` 保留在 §三 证据表中 |
| 未做 | 未跑全量 Jest（合同只点名 2 个 Python 单测文件）；未启停任何服务；未派任何真实任务；未触碰凭据；**未改 `.gitignore`**、**未放宽 G2 判定** |

## 〇、本轮返修说明（R2：父带差异返修第 1 次）

### 0.1 首轮到底发生了什么（不粉饰）

首轮（代码提交 `02692842` + WIP 提交 `df17ba1e`）**不是一次通过**：

- **功能面**：合同列出的验收命令首轮即全过 —— 31 tests OK、`--help` 退出 0 且预算参数仍在、`git diff --check` 退出 0。**功能实现本身没有被 G2 质疑，也不需要返修。**
- **越界面**：首轮跑 Python 测试时，**没有**加 `PYTHONDONTWRITEBYTECODE=1`，测试的 `importlib.util.spec_from_file_location(...) + exec_module(...)` 加载路径把 CPython 的字节码缓存写进了工作区；随后 `git add` 把这 4 个**生成物**一起带进 WIP `df17ba1e`：

  | # | 被带进 WIP 的生成缓存 | 字节数 |
  |---|---|---|
  | 1 | `scripts/__pycache__/stratix-dispatch-wrapper.cpython-314.pyc` | 4530 |
  | 2 | `scripts/__pycache__/stratix-dispatch.cpython-314.pyc` | 25583 |
  | 3 | `scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc` | 31162 |
  | 4 | `scripts/tests/__pycache__/test_stratix_dispatch_wrapper.cpython-314.pyc` | 12177 |

- **判定**：G2 据此判 `write_scope_violation`（改了合同允许清单之外的路径），首轮被拒。**缓存文件是生成物，不是有意的功能改动** —— 但"不是有意"不构成豁免，越界就是越界。
- **失败历史保留**：首轮的判定、首轮的 WIP 提交号、首轮那条"一次通过 = 是"的错误表述都已在本文件留下痕迹并被本节纠正，不删除、不改写。

### 0.2 本轮做了什么（仅限授权范围）

1. **精确删除 4 个缓存**（本轮**仅为删除**这 4 个路径获得授权）：

   ```bash
   git rm scripts/__pycache__/stratix-dispatch-wrapper.cpython-314.pyc \
          scripts/__pycache__/stratix-dispatch.cpython-314.pyc \
          scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc \
          scripts/tests/__pycache__/test_stratix_dispatch_wrapper.cpython-314.pyc
   ```

   `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/` 下的 3 个**既有**缓存是仓库里本来就跟踪着的历史文件，**未删未改**（删除授权只覆盖上面 4 个路径）。
2. **所有 Python 测试/help 命令加 `PYTHONDONTWRITEBYTECODE=1`**（只加在命令行前缀上，**不改全局配置、不改 `.gitignore`**）。这正是首轮缺的那一步：字节码缓存不落盘 → 工作区不再产生 `__pycache__` → 不可能再被误 `git add` 进 WIP。
3. **复核薄包装未被改动**：仍只做 `runpy.run_path(source, run_name="__main__")` 转发，`sys.argv[1:]` 原样透传、stdout/stderr 不加噪声、退出码 0/1/2/3 逐一保留；**不重写功能**。
4. **修正本报告的事实表述**（把"一次通过 = 是"改成"否"，把越界次数从 0 改成 1），并保留首轮全部真实证据。

### 0.3 本轮真实运行结果（`PYTHONDONTWRITEBYTECODE=1` 前缀下）

| # | 命令 | 真实结果 |
|---|---|---|
| R1 | `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper scripts.tests.test_stratix_dispatch` | 退出 0；**Ran 31 tests，OK**（13.897s） |
| R2 | `PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch.py --help` | 退出 0；stdout 含 `--idle-timeout-ms` / `--max-output-events` / `--wait` / `--wait-timeout`，stderr 为空 |
| R3 | `STRATIX_DISPATCH_SOURCE=<仓内真源> PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch-wrapper.py --help` | 退出 0；与 R2 的 stdout **逐字节相同**（`diff` 无输出） |
| R4 | `git diff --check` / `git diff --cached --check` | 均退出 0，无输出 |
| R5 | `find . -name "*.pyc"`（排除 `node_modules`、`.opencode`） | **无输出** —— 跑完测试后工作区**没有**任何新 `__pycache__` |
| R6 | `git status --short` | 仅 4 个缓存删除（`D`）+ 本报告 1 个修改（`M`）；**无任何新路径** |

> R1 的 stderr 里有一段 argparse 的 `usage:` 噪声（`error: unrecognized arguments: --worktree /old/path`）——
> 这是**既有** `scripts/tests/test_stratix_dispatch.py`（20 条，未改动）在进程内调用 `dispatch.main(argv)` 时的预期报错输出，
> **首轮同样存在**，不是本轮引入的，也不是本轮要修的范围（改动既有 20 条断言被合同明确禁止）。

---

## 一、漂移根因（实测复核，不是转述）

同一份调度脚本存在**两个互不引用、副本各自演化**的实体：

| 副本 | 路径 | md5 | 与真源的关系 |
|---|---|---|---|
| 真源 | `/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py` | `5d34f3ecd8fd87fa5b31865dfa4d7cc0` | 与本 worktree 内 `scripts/stratix-dispatch.py` **逐字节相同**（`diff` 无输出） |
| 旧副本（固定入口） | `/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py` | `284293d8a204b15c1f7c78f7bbf1ed55` | **不同**；`grep -c "idle-timeout-ms\|idle_timeout_ms"` = **0**（缺预算参数） |

漂移的具体机制（读旧副本源码确认）：

- 旧副本 `stratix-dispatch.py:196-197` 的 `result` 分支是**一次性读取**：
  `print_json(call(base, "stratix_task_result", {"task_id": a.task_id}))` ——
  `argparse` 里虽然**有** `--wait` / `--wait-timeout` 两个参数（`:161-162`），但 `result` 分支**完全不看 `a.wait`**，
  也没有 `run_result` / 共享的 `wait_until_terminal`。
- 真源 `scripts/stratix-dispatch.py:189-237` 有 `run_result(base, task_id, wait, wait_timeout)`，
  `--wait` 复用与 `assign` **同一个** `wait_until_terminal`（`:160-182`），
  超时打印 `{"timed_out": true, ...}` 到 stdout 并**退出 1**，终态 `failed/cancelled` 也退出 1。
- 真源另有 `--idle-timeout-ms` / `--max-output-events`（`:257-264`）及其门禁（`:294-308`），旧副本完全没有。

**根因不是"改漏了"，而是"没有单一真相"**：两份可执行副本靠人工拷贝同步，拷贝之后就各走各的。
只要还存在第二个可执行副本，任何"改主仓"的修复都会被旧副本悄悄吃掉 —— 实测（同一时刻、同一任务、同一 MCP）：

| 调用 | 耗时 | 退出码 | 结果 |
|---|---|---|---|
| 旧副本 `result --task-id task_1796532235023_19 --wait --wait-timeout 8`（任务仍在 `running`） | **0.123s** | **0** | 立即返回，**根本没等** |
| 真源 `result --task-id task_1796532235023_19 --wait --wait-timeout 8`（同一任务） | **8.122s** | **1** | 真等到超时，`stdout` 有 `{"timed_out": true, ...}`，`stderr` 有 `result 等待超时，未到终态` |

⇒ 旧入口把"还在跑"报成"成功"，这正是"看起来在等终态其实立刻返回"的现场证据。

## 二、迁移方式（薄包装，唯一执行真相）

新增 `scripts/stratix-dispatch-wrapper.py`（**不复制任何业务实现**，只是"找真源 → 原样执行 → 保留退出码"）：

1. **真源解析**：`STRATIX_DISPATCH_SOURCE` 环境变量优先；缺省常量
   `DEFAULT_SOURCE_PATH = "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py"`（自动驾驶专用检出）。
   **没有任何 sibling 回退**（回退到同目录的 `stratix-dispatch.py` = 漂移复发，故明确禁止）。
2. **执行方式**：`runpy.run_path(source, run_name="__main__")` —— 真源以 `__main__` 身份运行，
   走它自己的 `if __name__ == "__main__": sys.exit(main())` 路径，**不改动** `scripts/stratix-dispatch.py` 一行。
3. **参数原样透传**：`sys.argv[1:]` 一字不改；`sys.argv[0]` 替换为真源路径
   （使 argparse 的 `prog` 与直接调用真源一致，`--help` 逐字节相同 —— 见下表实测）。
4. **stdout / stderr / 退出码保留**：
   - 真源 `sys.exit(n)` ⇒ 包装退出 `n`；
   - 真源抛未捕获异常 ⇒ 打印 traceback 到 stderr，退出 `1`（错误**不吞**）；
   - 真源缺失 / 路径不是普通文件 ⇒ stderr 明确报错，退出 `2`，**不静默回退旧副本**。
5. **不降低 `result --wait` 的失败/超时退出码语义**：包装只是透传，真源的
   "超时 ⇒ stdout `{"timed_out": true}` + 退出 1"、"终态 failed/cancelled ⇒ 退出 1" 原封不动（见 §三 实测）。

> 说明（写给父会话）：包装的**缺省**真源按合同固定为自动驾驶专用检出，因此
> ① 它总是执行**检出**里的那份真源（不是当前 worktree 的未提交改动 —— 这是"唯一真相"的应有之义）；
> ② 迁移期可用 `STRATIX_DISPATCH_SOURCE` 指向别的路径；
> ③ 部署到 `stratix-docs` 后，缺省仍指向自动驾驶检出 —— 这是刻意的：固定入口不再拥有自己的实现。

## 三、真实测试结果（**首轮**实际运行，非转述；本轮复跑见 §〇.3）

| # | 命令 | 真实结果 |
|---|---|---|
| 1 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper scripts.tests.test_stratix_dispatch` | 退出 0；**Ran 31 tests，OK**（11 wrapper + 20 既有 dispatch 全过，无一条既有断言被改动） |
| 2 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` | 退出 0；**Ran 11 tests，OK**（0.43s） |
| 3 | `python3 scripts/stratix-dispatch.py --help` | 退出 0；help 中 `--idle-timeout-ms` / `--max-output-events` / `--wait` / `--wait-timeout` **全部仍在**（`result --wait` 说明亦在） |
| 4 | `git diff --check` | 退出 0，无输出 |
| 5 | `python3 scripts/stratix-dispatch-wrapper.py --help`（`STRATIX_DISPATCH_SOURCE` 指向仓内真源） | 退出 0；输出与 #3 **逐字节相同**（`prog` 亦为 `stratix-dispatch.py`） |
| 6 | `env -u STRATIX_DISPATCH_SOURCE python3 scripts/stratix-dispatch-wrapper.py --help`（走**缺省**真源） | 退出 0；同上，说明缺省路径解析可用 |
| 7 | `env -u STRATIX_DISPATCH_SOURCE python3 scripts/stratix-dispatch-wrapper.py status`（**连活 MCP 实探**，7724） | 退出 0；`# MCP: http://127.0.0.1:7724/mcp` + 26 个工具清单 + `stratix_driver_status` 真值 |
| 8 | `env -u STRATIX_DISPATCH_SOURCE python3 scripts/stratix-dispatch-wrapper.py result --task-id task_1796532235023_19 --wait --wait-timeout 8` | **耗时 8.122s，退出 1**；stdout 有 `{"timed_out": true, "task_id": ..., "last_observed": {"status": "running", ...}}`；stderr 有 `result 等待超时，未到终态` ⇒ **等待与超时退出码语义被如实保留** |
| 9 | 对照：旧副本 `python3 /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py result --task-id task_1796532235023_19 --wait --wait-timeout 8` | **耗时 0.123s，退出 0**，任务仍在 `running` ⇒ 复现漂移证据（见 §一） |

（第 7/8 条为**只读**实探：只调用 `tools/list` / `stratix_driver_status` / `stratix_task_wait` / `stratix_task_result`；
未 assign、未派活、未 cancel、未改任何任务状态。）

> **轮次说明（重要，别把轮次混在一起读）**：上表 #1–#9 是**首轮**跑出来的真实数据，**原样保留、不删除、不改写** ——
> 包括那条**失败/漂移证据**：#8 真源 `result --wait` **耗时 8.122s、退出 1**（`{"timed_out": true}`），
> #9 旧副本同参数 **耗时 0.123s、退出 0**（任务仍 `running`）。**"失败"和"越界"都属于必须留痕的历史，不许粉饰。**
> 本轮（R2）的复跑见 §〇.3：只复跑了合同点名的**本地**命令（31 tests、`--help` 字节对比、`git diff --check`、
> `git status`、`.pyc` 扫描），**没有**重跑 #7–#9 这些连活 MCP 的实探 —— R2 的合同范围是"清缓存 + 修报告"，
> 重跑实探既无必要也会产生与本轮目标无关的外部动作；§五 第 2 条已把部署面复测留给父会话。

### 新增用例清单（真实测试名，11 条）

`scripts/tests/test_stratix_dispatch_wrapper.py`：

1. `test_arguments_are_passed_through_verbatim` —— 参数逐个原样透传，`argv[0]` 指向真源
2. `test_argv0_becomes_source_path_and_args_stay_ordered` —— `argv[1:]` 顺序不变
3. `test_stdout_and_stderr_are_preserved_without_extra_noise` —— stdout/stderr **逐字节**保留，包装不追加噪声
4. `test_exit_code_is_preserved` —— 退出码 0/1/2/3 逐一保留
5. `test_source_raising_exception_is_visible_and_nonzero` —— 真源抛异常 ⇒ 退出 1 + stderr 有 traceback
6. `test_missing_source_fails_loudly_and_nonzero` —— 缺文件 ⇒ 退出 2 + stderr 点名路径 + stdout 为空
7. `test_source_path_that_is_a_directory_fails_loudly` —— 路径不是文件 ⇒ 退出 2
8. `test_missing_source_does_not_fall_back_to_the_stale_sibling_copy` —— 真源缺失时**不**回退旧副本
9. `test_source_env_var_takes_precedence_over_default` —— 环境变量优先
10. `test_default_source_is_the_autopilot_checkout` —— 缺省常量为自动驾驶专用检出
11. `test_wrapper_runs_real_source_help_unchanged` —— 包装指向真源时 `--help` 与直接调用**完全一致**

夹具全部是**临时目录里的最小 Python 真源替身**（`tempfile.TemporaryDirectory`），
**不访问网络、不读写凭据、不派真实任务**；唯一的"真源"用例只跑 `--help`（argparse，不触网）。

## 四、改动文件（全部在合同允许清单内）

### 4.1 首轮（`02692842` + `df17ba1e`）

| 文件 | 性质 | 说明 |
|---|---|---|
| `scripts/stratix-dispatch-wrapper.py` | **新增** | 薄包装：真源解析 + `runpy.run_path` 执行 + stdout/stderr/退出码透传 |
| `scripts/tests/test_stratix_dispatch_wrapper.py` | **新增** | 11 条 wrapper 用例（临时替身，无网络） |
| `reports/weak-model/task-245.md` | **新增** | 本报告 |

### 4.2 本轮 R2（返修第 1 次）

| 文件 | 性质 | 说明 |
|---|---|---|
| `scripts/__pycache__/stratix-dispatch-wrapper.cpython-314.pyc` | **删除** | 首轮越界带入 WIP 的生成缓存 |
| `scripts/__pycache__/stratix-dispatch.cpython-314.pyc` | **删除** | 同上 |
| `scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc` | **删除** | 同上 |
| `scripts/tests/__pycache__/test_stratix_dispatch_wrapper.cpython-314.pyc` | **删除** | 同上 |
| `reports/weak-model/task-245.md` | **修改** | 纠正"一次通过"与越界次数的事实表述，补充 §〇 本轮返修说明 |

**本轮未改动**（有意）：

- `scripts/stratix-dispatch-wrapper.py` —— **一个字节都没动**（只复核，不重写；§〇.2 第 3 条 + R3 实测）。
- `scripts/tests/test_stratix_dispatch_wrapper.py` —— 一个字节都没动（11 条用例原样通过）。
- `scripts/stratix-dispatch.py`（真源）—— 一个字节都没动。
- `scripts/tests/test_stratix_dispatch.py`（既有 20 条）—— 一个断言都没改，原样通过。
- `.gitignore` —— **未改**（合同明确禁止；本轮靠命令行 `PYTHONDONTWRITEBYTECODE=1` 解决生成物问题，而不是靠放宽忽略规则）。
- 全局配置（shell rc / git config / 环境持久化）—— **未改**。
- `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/` 下 3 个**既有**跟踪缓存 —— **未删未改**（删除授权只覆盖上表 4 个路径）。
- `stratix-docs` 仓库 —— **未写入任何文件**（合同要求 worker 不写另一个仓库）。
- 主检出 `/home/hotjp/Work/stratix-autopilot` —— **未写入任何文件**（只读比对 + 作为包装缺省真源被执行；该检出下 `scripts/__pycache__/` 是**首轮之前**就存在的未跟踪目录，本轮未触碰）。
- 任何 `docs/`、`src/`、`package.json`、锁文件 —— 未动。

## 五、留给父会话的后续事项（本单**故意未做**）

1. **部署**：把 `scripts/stratix-dispatch-wrapper.py` 复制到 `stratix-docs` 的固定入口
   （替换那份旧副本 `/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py`），
   使固定入口**不再拥有自己的实现**，只做转发。必须在**合并本分支之后**做（worker 内不写另一个仓库）。
2. **终态 / 超时实探**：在部署后的固定入口上，对一个**真任务**跑一次
   `result --task-id <已终态> --wait`（应等到终态、退出 0）
   与一次 `--wait-timeout <短>`（应超时、退出 1、stdout 含 `timed_out`），
   确认部署面与本 worktree 实测一致（§三 第 8 条）。本单已在**主仓真源**上做完等价实探，
   部署面的复测留给父会话（合同指定）。
3. **真源同步**：包装缺省指向自动驾驶检出；合并后主检出需 `git pull` 到含最新真源的提交，
   否则固定入口转发到的仍是旧真源（**这不是包装能修的** —— 包装只保证"转发到唯一那一份"，不保证"那一份已更新"）。
4. **旧副本的清理**：`stratix-docs` 旧副本若还留在别处（不止脚本本体），需要人工扫一遍，
   否则"第二个可执行副本"仍在，漂移仍会复发。**本单没有扫描 `stratix-docs` 全仓**（只读比对了那一个文件）。

## 六、复核指引（副驾可自查的点）

1. `scripts/stratix-dispatch-wrapper.py` 搜 `runpy.run_path` + `run_name="__main__"`：确认真源以 `__main__` 身份执行。
2. 同文件搜 `DEFAULT_SOURCE_PATH` / `STRATIX_DISPATCH_SOURCE`：确认**没有** sibling 回退分支
   （`os.path.isfile` 不通过即退出 2）。
3. 同文件搜 `sys.exit` / `EXIT_SOURCE_UNAVAILABLE` / `EXIT_SOURCE_ERROR`：确认退出码语义是
   真源 `n` → `n`、异常 → 1、真源缺失 → 2。
4. `scripts/tests/test_stratix_dispatch_wrapper.py`：确认夹具只在 `tempfile.TemporaryDirectory` 里写文件，
   无网络、无凭据、无真实派单；唯一"真源"用例只跑 `--help`。
5. 重跑合同验收命令（**注意 `PYTHONDONTWRITEBYTECODE=1` 前缀不可省** —— 这正是首轮越界的根因）：

   ```bash
   PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper scripts.tests.test_stratix_dispatch
   # 预期：Ran 31 tests，OK，退出 0
   PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch.py --help
   # 预期：退出 0，预算参数 --idle-timeout-ms / --max-output-events / --wait / --wait-timeout 仍在
   git diff --check            # 预期：退出 0，无输出
   git status --short          # 预期：仅 4 个缓存删除 + 本报告修改，无任何新路径
   find . -name '*.pyc' -not -path './node_modules/*' -not -path './.opencode/*'
   # 预期：无输出（跑完测试后工作区不再产生 __pycache__）
   ```

6. 越界自查：`git show --stat df17ba1e`（首轮 WIP）里能看到那 4 个 `.pyc`；
   本轮 `git log -p --stat` 里它们应以 `D` 出现，且**没有**任何新增 `.pyc`。
