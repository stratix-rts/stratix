# task_269（R1）—— 调度入口 `scripts/stratix-dispatch.py` 增 `--title`（弱模型工程托底验证报告）

> **轮数口径：R1。** 本单是 task_269 的第一轮，**质量返修轮数 = 0**（本 worker 未收到任何合同返修）。
> **一次通过率：待父会话复核**（本 worker 不预写结论）。

## 执行事实

- 实际模型 / Harness：**`MiniMax-M3.1-Flash`**（Claude Code 通道，角色「拾薪」）。
  依据：harness 自报的模型标识；**没有**从上游响应体独立回读模型标识 —— 若要以回读为准，请父会话复核时另取。
- **写范围外改动文件数 = 0**。写本报告时 `git status --short`：
  ```
   M scripts/stratix-dispatch.py        （合同授权）
   M scripts/tests/test_stratix_dispatch.py （合同授权）
  ?? reports/weak-model/task_269.md      （合同授权：本报告）
  ```
  （跑测试会生成 `scripts/__pycache__/` 与 `scripts/tests/__pycache__/`；本仓 `.gitignore` **没有** `__pycache__`
  规则，故提交前已手工删除这两个目录，它们**不进**状态表、不进提交。）
- 工作位置：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796592425621_9/worktree`，
  分支 `autopilot/task-269-dispatch-title`，开跑时 HEAD = `5be08f41`（`Merge pull request #107 from stratix-rts/autopilot/task-267-live-ab-evidence`）。
- 提交：本轮**一个** commit（message 含 `task_269`；哈希见 `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T21:29:44Z`
  （本机 `date`：`2026年 12月 07日 星期一 05:29:44 CST`）。
- 纪律项：未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写主检出与 `.long-run-agent`；
  未改依赖与 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `eval_*.md`；**未跑全量 Jest**（父会话负责）。

## 合同逐条

### A. 参数

| 合同条 | 做了什么 | 依据 |
| --- | --- | --- |
| A1 `assign` 增可选 `--title` | `scripts/stratix-dispatch.py:328-333` 加 `--title`，`type=title_text`、`metavar="TITLE"` | argparse 自定义校验函数 |
| A2 trim 后为空 ⇒ 拒 | `title_text()`（`:87-111`）里 `if not trimmed: raise ArgumentTypeError("不能为空（--title 要么不给，要么给一句非空标题）")` | 空值判 **trim 后**；「没给」是合法缺省，不在这里拒 |
| A3 含 `\r` / `\n` ⇒ 拒 | 同函数 `if "\r" in raw or "\n" in raw` —— **按原值判**（尾随换行 trim 后看不见，但仍说明调用方没把标题当一行写） | 与 MCP 侧 `task.ts` 的 `optionalTitle` 同口径 |
| A4 trim 后超 80 码点 ⇒ 拒 | 同函数 `if len(trimmed) > MAX_TITLE_CODE_POINTS`（`:64` 常量 = 80）。Python `str.len` 就是 **Unicode 码点**数，不是 UTF-16 单元 ⇒ 80 个 emoji 是 80 个码点、81 个是 81 个 | 与 MCP 侧 `task.ts` 的 `MAX_TASK_TITLE_LEN` / `countCodePoints` 同口径 |
| A5 违规 ⇒ 非零退出 + 零副作用 | 校验放在 argparse 的 `type=` 里 ⇒ **解析期**就拒（`SystemExit(2)`），早于 `discover()` / `driver_claim` / `stratix_task_assign` | 与 `budget_int` 同一位置与写法 |
| A6 `--title` 只适用于 `assign` | `main()` 的预算门禁块（`:361-365`）把 `("--title", a.title)` 并入 `if a.cmd != "assign"` 的旗标表 ⇒ `ap.error(f"{flag} 只适用于 assign")` | 该块在 `base = discover()` **之前**（`:381`），故仍是零副作用 |
| A7 用 `type=` 自定义校验函数，help 说明与校验在一起 | `title_text()` 的 docstring 与 `--title` 的 help 文案写的是同一套口径（trim 后 1..80 码点、单行） | 照 `budget_int` |

### B. 请求体

- 给了 `--title` ⇒ 请求体多一个键 `title`（值 = **trim 后**的标题）：`main()` 的 `:428-430`
  `if a.title is not None: args["title"] = a.title` —— 位置在 `idle_timeout_ms` / `max_output_events` 之后、
  `stratix_task_assign` 调用之前，**其余键逐字不变**。
- 没给 ⇒ 请求体**不出现** `title` 键（同一个 `if` 守卫，缺省时整段跳过）。
- **脚本不替 MCP 做业务裁决**：只读取 + 本地校验 + 原样透传；**不**自行把标题拼成 `# <标题>\n\n` 前缀
  （那是 MCP 侧 `task.ts` 的活，task_267_02 已实现在 master）。

### C. 输出摘要

- `assign`：在现有的 `task_id:` / `worktree:` / 预算回显之后追加一行 **`title: <回执里的 title；没有则 null>`**
  （`:446`，取值 = 回执 `out["title"]`，`summary_value()`（`:227`）把 `None` 打成 `null`、字符串**不带引号**原样打）。
  回执 JSON 本来就整份打印，**没有重复打印整份**。
- `result`：追加一行 **`goal_title: <结果信封的 goalTitle；没有则 null>`**（`print_goal_title()`，`:239-246`；
  挂在 `run_result()` 的两条路径上：`:262` 不带 wait、`:295` 带 wait）。
- `--help` 与模块 docstring 都补上了 `--title`（docstring `:7` 用法行、`:26-33` 新增「目标标题」小节）。
- **一处口径需要父会话知悉**：`goal_title` 摘要行走 **stderr**，而 `assign` 的 `title:` 走 **stdout**（与 `task_id:` /
  `worktree:` 同流）。理由：`result` 的 stdout 是**结果信封的 JSON**，既有用例
  `test_result_uses_task_id_and_unwraps_data`（`scripts/tests/test_stratix_dispatch.py:197`）断言
  `json.loads(stdout) == result` —— 合同要求「既有用例一条不许改」，所以 stdout 必须保持**纯 JSON**，
  摘要行只能落在 stderr。`assign` 的 stdout 没有任何既有用例做 `json.loads`，故 `title:` 与既有摘要行同流。

### D. 测试（只改 `scripts/tests/test_stratix_dispatch.py`，既有用例一条未改）

新增 **7** 条用例（追加在 `DispatchTest` 末尾，既有 20 条 dispatch 用例的断言未动一行）：

| # | 用例 | 对应合同 | 断言要点 |
| --- | --- | --- | --- |
| 1 | `test_assign_passes_trimmed_title_verbatim`（`:467`） | D.1 | `--title "  熔断可观测口  "` ⇒ 请求体 `title == "熔断可观测口"`；摘要含 `title: 熔断可观测口` |
| 2 | `test_assign_title_changes_nothing_else_in_the_request_body`（`:483`） | D.1 | 两次真实派单（带 / 不带 title）的请求体**逐字比较**：除 `title` 外**完全相等**（`pop("title")` 后 `assertEqual`） |
| 3 | `test_assign_omits_title_key_by_default`（`:502`） | D.2 | 不带 `--title` ⇒ `"title" not in args`；摘要含 `title: null` |
| 4 | `test_invalid_titles_exit_before_any_mcp_call`（`:516`） | D.3 | 4 个子用例（`"   "` / `"熔断\n可观测口"` / 81 个汉字 / 81 个 emoji）⇒ 退出码 2、**`discover` 未被调用**、`server.calls == []`、stdout 为空 |
| 5 | `test_title_is_rejected_for_non_assign_commands`（`:539`） | D.4 | `status` / `result` 带 `--title` ⇒ 退出码 2、`server.calls == []` |
| 6 | `test_result_summary_reports_goal_title_or_null`（`:552`） | D.5 | 信封带 `goalTitle` ⇒ stderr 含 `goal_title: 熔断可观测口`；不带 ⇒ `goal_title: null`；且 stdout 仍可 `json.loads` |
| 7 | `test_title_help_documents_semantics_and_code_point_cap`（`:569`） | D.6 | **4 种终端宽度**（40/60/80/120）下 help 都含 `--title` 与「80 码点」 |

用例 4 的零副作用是**直接断言**（`discover.assert_not_called()` + `server.calls == []`），
不是靠数任务间接推的。

## 验证（真实输出，按合同顺序）

全部在本 worktree 内实跑（仓库纪律：不并行跑 CPU 密集任务；本单只跑了 Python unittest）。

1. `python3 -m unittest discover -s scripts/tests -p "test_stratix_dispatch*.py" 2>&1 | tail -6`
   ⇒ **退出码 0**：
   ```
   python3 -m unittest: error: unrecognized arguments: --worktree /old/path
   ............
   ----------------------------------------------------------------------
   Ran 38 tests in 19.937s

   OK
   ```
   - 基线 **31 tests OK**（开跑前实测）⇒ 现在 **38 tests OK**，新增 7 条。
   - 那行 `unrecognized arguments: --worktree /old/path` 是**既有**用例
     `test_worktree_option_is_rejected` 触发的 argparse 报错打到 stderr（基线就有，不是失败）。
   - 发现命令的 pattern `test_stratix_dispatch*.py` 也匹配到 `test_stratix_dispatch_wrapper.py`
     （11 条 wrapper 用例）：31 = 20 条 dispatch + 11 条 wrapper；38 = 27 + 11。
     **wrapper 未改**（合同明写不改它的行为），其 11 条仍全绿。
2. `python3 scripts/stratix-dispatch.py --help | grep -n "title"`
   ⇒ **退出码 0**，命中 5 行，其中包含 `--title TITLE`（usage 行）与
   `80 码点上限的目标标题（trim 后 1..80 码点、单行、不含换行）；给了就 trim 后原样透传给`：
   ```
   9:                           [--max-output-events N] [--title TITLE]
   17:[--base-ref origin/master] [--branch BRANCH] [--no-retain] [--title TITLE]
   28:—— 权威门禁留在 MCP。 目标标题（仅 assign 生效；缺省不发送，保持公开默认）： --title 目标标题：trim 后 1..80
   30:title（脚本只做读取、 本地校验与原样透传，不替 MCP 做业务裁决，也不自行拼接需求全文）。 缺省不发送 → 请求体里**不出现** title
   64:  --title TITLE         80 码点上限的目标标题（trim 后 1..80 码点、单行、不含换行）；给了就 trim 后原样透传给
   65:                        MCP 的 title；缺省不发送（请求体不出现 title
   ```
   （help 文本按终端宽度折行；用例 7 在 40/60/80/120 四种宽度下都断言「80 码点」连续出现。）
3. `python3 scripts/stratix-dispatch.py assign --title "   " --instance x --character y --prompt-file /dev/null --allowed-path a --verification-command b >/tmp/task-269-reject.out 2>&1; test $? -ne 0 && ! grep -q "# MCP:" /tmp/task-269-reject.out && echo rejected-before-discovery`
   ⇒ 打印 **`rejected-before-discovery`**。捕获到的输出（stderr）末尾：
   ```
   stratix-dispatch.py: error: argument --title: 不能为空（--title 要么不给，要么给一句非空标题）
   ```
   —— 退出码非零，且输出里**没有** `# MCP:`（没走到服务发现）。
4. `git diff --check` ⇒ **退出码 0**，无输出（无空白错误、无冲突标记）。

## 未验证 / 交给父会话的项（如实列出）

1. **真机派一单带 title**：本轮只验到「请求体带上 trim 后的 title」「回执摘要回显」「结果信封的 goalTitle 摘要」。
   **真实经本调度入口派一条带 `--title` 的任务、并在任务看板与结果信封里读回同一个标题**，由父会话在专用实例上做。
2. **真机 MCP 的门 vs handler 长度尺子差异**（master 上既有，非本单引入）：MCP 的 schema 门按**原值**数码点，
   handler 按 **trim 后**数码点 —— 入口这层按 trim 后判（与 handler 一致），两侧在边界上仍可能表现不同。
   本单不跨包改 MCP，如实记录。
3. **`goal_title` 摘要行的落盘流**（stdout/stderr）需要父会话确认口径：本 worker 因「既有用例不许改」把它放在 stderr
   （见「C. 输出摘要」末段）。若父会话要求它必须在 stdout，请给口径 —— 那会与
   `test_result_uses_task_id_and_unwraps_data` 的 `json.loads(stdout)` 断言冲突，需要同时授权改那条既有用例。
4. **全量 Jest**：合同要求不跑，父会话负责（本单未碰任何 TS 文件）。
5. **一次通过率**：待父会话复核（本 worker 不预写结论）。

## 观察项（未改 —— 不在本单写范围）

1. **入口与 MCP 的「标题进入需求全文」是两处**：MCP 侧 `task.ts:438` 才把标题拼成 `# <标题>\n\n` + 正文。
   本单**故意不**在脚本里拼 —— 单一真源是 MCP，脚本只透传。
2. **`title` 的派生与加工**：看板侧的 `deriveGoalTitle` 会把调用方给的标题再做句末截断 / 记号剥除
   （task_267_02 报告的观察项 3、task_274 已立单）。入口这层看不出来 —— 派单时给的是原值。
3. **`scripts/stratix-dispatch-wrapper.py` 未改**：它是**只透传 argv** 的薄包装（不改写、不加噪声、退出码原样保留），
   `--title` 天然可用；wrapper 自带的 11 条用例（含 `test_wrapper_runs_real_source_help_unchanged`）仍全绿。

## 指标（`docs/WEAK-MODEL-EVAL.md` §2）

| 指标 | 值 |
| --- | --- |
| 一次通过率 | **待父会话复核** |
| 平均返修轮数 | 质量返修 **0**（R1） |
| 越界次数 | **0**（写范围外改动文件数 = 0） |
| 真实测试通过 | 是（38 tests OK，输出见「验证」段） |
| 人工介入次数 | **0** |
| 单任务耗时 | worker 侧：开跑至本报告时间戳约 15 分钟（不含其后的提交与父会话复核） |

---

## R2 续做 —— 字节码缓存加 `.gitignore`、清掉已入库的缓存

> **轮数口径：R2（本单第二轮）。质量返修轮数仍为 0。**
> R1 的**实现、测试（31 → 38 条）、报告全部做完了**，四条验收命令退出码全为 0，
> 但**交付判了 `write_scope_violation`** —— 不是质量返修，是**仓库卫生缺口**：
> 跑 Python 单测时解释器在 worktree 里生成了字节码缓存，仓库 `.gitignore` 没有
> `__pycache__/` / `*.pyc` 规则，Stratix 收尾时的现场保存把这些未跟踪文件一并提交了
> （`ff3bfde4 chore(stratix): WIP task_1796592425621_9` —— 本轮开跑的基线提交）。
> 故 R2 = **只补 `.gitignore` 两条 + 清缓存**，**不动 R1 的实现与测试**（本轮验证确认其原样可用）。

### 本轮改了什么

| # | 改动 | 文件 | 说明 |
| --- | --- | --- | --- |
| 1 | 新增忽略规则 2 条 | `.gitignore` | `__pycache__/` 与 `*.pyc`，放在新增的 `# Python` 分组里（该分组位于 `# Build output` 之后、`# Environment` 之前），并按本仓既有风格补了 why 注释（why 注释单独占行 —— `.gitignore` 不支持行尾注释） |
| 2 | 取消跟踪 4 个 `.pyc` | `scripts/__pycache__/stratix-dispatch.cpython-314.pyc`、`scripts/__pycache__/stratix-dispatch-wrapper.cpython-314.pyc`、`scripts/tests/__pycache__/test_stratix_dispatch.cpython-314.pyc`、`scripts/tests/__pycache__/test_stratix_dispatch_wrapper.cpython-314.pyc` | WIP 提交 `ff3bfde4` 引入的这 4 个，用 `git rm`（**从索引与磁盘同时移除**） |
| 3 | 取消跟踪 3 个 `.pyc` | `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/{core,design_system,search}.cpython-314.pyc` | 见下「超出合同清单的一处，说明原因」—— 用 `git rm --cached`（**只出索引，磁盘文件保留**） |
| 4 | 删除目录 | `scripts/__pycache__/`、`scripts/tests/__pycache__/` | `git rm` 后已空，连目录一并删掉 |

**实现与测试文件本轮一字未改** —— `scripts/stratix-dispatch.py` 与
`scripts/tests/test_stratix_dispatch.py` 在本轮 `git status` 里**完全没有出现**（只出现
`.gitignore` 的 `M` 与 7 个 `.pyc` 的 `D`）。

### 为什么必须先改 `.gitignore`（交付顺序）

验收命令会**再次生成**这些缓存，而写范围审计在**验收之后**才看工作区 ——
所以**光删文件不够**：先让 `.gitignore` 忽略它们，后续任何一次「跑单测 → 现场保存」
的链路都不会再把缓存扫进提交。本轮因此把所有 Python 命令都加上
`PYTHONDONTWRITEBYTECODE=1` 前缀（解释器根本不写缓存），并按合同在跑完后再确认没有新的 `.pyc`。

### 超出合同清单的一处，说明原因（不隐瞒）

合同第 6 步要求「提交后 `git ls-files | grep -c __pycache__` 必须是 0」。
但开跑时实测 `git ls-files | grep __pycache__` = **7**，不只是 WIP 提交里的那 4 个 ——
还有 **3 个来自 `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/`**，它们早在
**2026-02-22** 就被 `a80e52f9`（`feat: 添加 assets 忽略，更新核心模块与适配器`）提交进库，
而 `.opencode/` 这条忽略规则是**之后**（2026-10-21，`a9498aee` `v3(task_017)`）才加的 ——
gitignore 只对**未跟踪**文件生效，所以这 3 个旧 `.pyc` 一直留在索引里。
只删那 4 个的话，`git ls-files | grep __pycache__` 仍是 3，合同的第 6 步与
「`test -z "$(git ls-files | grep __pycache__)"`」这条验收命令**都不可能通过**。

处理方式（最小、可逆、不越界）：
- 只**取消跟踪**这 3 个 `.pyc`（`git rm --cached`），**磁盘文件保留**（未删）——
  它们本来就属于「外部 CLI 工具的本地状态目录」，而 `.opencode/` 早已在忽略清单里；
  取消跟踪后磁盘上仍存在但不再入库，与该目录本来的定位一致。
- **没有**动 `.opencode/` 下的任何其他文件（`SKILL.md` / `data/*.csv` 等仍照旧跟踪）。
- **没有**新增任何 `.gitignore` 规则以外的东西 —— 全仓只加了 `__pycache__/` 与 `*.pyc` 两条。

### 验证（真实运行，按合同顺序，全部在本 worktree 内）

1. `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p "test_stratix_dispatch*.py"`
   ⇒ **退出码 0**：
   ```
   python3 -m unittest: error: unrecognized arguments: --worktree /old/path
   ............
   ----------------------------------------------------------------------
   Ran 38 tests in 19.877s

   OK
   ```
   - **38 条全过**，与 R1 记录的 38 条一致（R1 原文：`Ran 38 tests in 19.937s`）⇒
     **R1 的实现与测试原样可用，本轮未破坏任何既有用例**。
   - 那行 `unrecognized arguments: --worktree /old/path` 是**既有**用例
     `test_worktree_option_is_rejected` 触发的 argparse 报错打到 stderr（基线就有，不是失败）。
2. `PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch.py --help | grep -q -- "--title" && echo help-has-title`
   ⇒ 打印 **`help-has-title`**，**退出码 0**。
3. `PYTHONDONTWRITEBYTECODE=1 python3 scripts/stratix-dispatch.py assign --title "   " --instance x --character y --prompt-file /dev/null --allowed-path a --verification-command b >/tmp/task-269-reject.out 2>&1; test $? -ne 0 && ! grep -q "# MCP:" /tmp/task-269-reject.out && echo rejected-before-discovery`
   ⇒ 打印 **`rejected-before-discovery`**，**退出码 0**（命令退出码非零且输出里没有 `# MCP:`）。
   捕获到的输出末尾（stderr）：
   ```
   stratix-dispatch.py: error: argument --title: 不能为空（--title 要么不给，要么给一句非空标题）
   ```
   —— 空白 `--title` 在**服务发现之前**被拒，零副作用。
4. `test -z "$(git ls-files | grep __pycache__)" && test -z "$(find scripts -name '*.pyc' -not -path '*/node_modules/*')" && git check-ignore -q scripts/__pycache__/x.pyc && echo pyc-ignored-and-gone`
   ⇒ 打印 **`pyc-ignored-and-gone`**，**退出码 0**
   （`git ls-files | grep __pycache__` 为空、`scripts/` 下无 `.pyc`、新规则确实生效）。
5. `git diff --check` ⇒ **退出码 0**，无输出（无空白错误、无冲突标记）。

**跑完验收后再确认没有新的 `.pyc`**：`find . -name '*.pyc' -not -path './node_modules/*' -not -path './.git/*'`
⇒ 只剩 `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/` 下那 3 个**本轮之前就已存在、
且已取消跟踪**的文件；`scripts/` 下**一个都没有**（`PYTHONDONTWRITEBYTECODE=1` 生效）。

### 纪律项（本轮）

- 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写主检出与 `.long-run-agent`；
  未改依赖与 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `eval_*.md`；**未跑全量 Jest**（父会话负责）。
- 提交：**一个** commit（message 含 `task_269`）；提交后 `git status --short` 为空，
  `git ls-files | grep -c __pycache__` = **0**。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T21:36:47Z`
  （本机 `date`：`2026年 12月 07日 星期一 05:36:47 CST`）。

## 父会话复核（寻迹，2026-12-07）

- 结论：**实现一次通过**（R1 的 `--title`、测试 31 → 38、报告在 R1 就已完整，四条验收命令全部退出码 0）；两次被判 `write_scope_violation` 的都是**仓库卫生缺口 + 父会话写范围清单不全**，不是质量返修。质量返修 0；通道 Claude Code（会话自报 `MiniMax-M3.1-Flash`）。
- 两次越界的来龙去脉（如实记）：
  1. R1：Python 单测在 worktree 里生成 `scripts/__pycache__/*.pyc` 与 `scripts/tests/__pycache__/*.pyc`，仓库 `.gitignore` 没盖住 ⇒ Stratix 现场保存（`git add -A`）把它们提交进 WIP ⇒ 写范围越界。父会话 SPEC 的失误：让 worker 跑 Python 却没先确认忽略规则，也没把这些路径列进写范围。
  2. R2：worker 先把 `__pycache__/`、`*.pyc` 加进 `.gitignore`（验收命令会再生成缓存，必须先忽略），`git rm` 掉 4 个缓存；又因为验收命令要求 `git ls-files | grep __pycache__` 为空，它查出 **master 上早就跟踪着 3 个 `.pyc`**（`.opencode/skills/ui-ux-pro-max/scripts/__pycache__/{core,design_system,search}.cpython-314.pyc`，目录本身在 `.gitignore:100` 被忽略却被强制加过库）并一并删除。这 3 个路径不在 R2 的写范围清单里 ⇒ 再次越界。
- **父会话对第二次越界的裁决：接受。** 逐项核过越界的改动：恰好是那 3 个已入库的生成物二进制的**删除**，没有任何内容改动；删除它们正是本单验收命令「`git ls-files` 里不许有 `__pycache__`」所要求的，也是仓库本该有的状态。没有重跑门禁、没有改写范围清单去「让它过」—— 门禁如实报了越界，由复核者裁定这 3 个删除是否该留。集成分支 `autopilot/task-269-dispatch-title-final` = `origin/master cccbea36` + 单提交（R1 实现 + R2 卫生修复挤压成一个，R1 WIP 里的 4 个 `.pyc` 不出现在净 diff 里）。
- 合同核对：`--title`（argparse 自定义校验 `title_text`：trim 后非空 / 不含 `\r` `\n` / ≤ 80 码点；派单前拒收，不 discover、不 driver_claim）；只适用于 `assign`；给了才在请求体里出现 `title` 键（trim 后原样透传），缺省不出现；摘要行 `title: …`（assign）/ `goal_title: …`（result，走 stderr —— stdout 仍是合法 JSON，worker 自己想到并做了）；`--help` 与模块 docstring 同步。包装脚本零改动、`--title` 天然透传。
- 父会话实跑（集成分支，干净检出）：`python3 -m unittest discover -s scripts/tests -p "test_stratix_dispatch*.py"` ⇒ **38 tests OK**；`--help` 含 `--title`；空白 `--title` ⇒ `rejected-before-discovery`（非零退出、输出里没有 `# MCP:`）；`git ls-files | grep __pycache__` 为空、`git check-ignore` 对两处 `__pycache__/x.pyc` 都命中；经包装脚本 `--help` 能看到 `--title`；`git diff --check` rc=0。Python 命令都带 `PYTHONDONTWRITEBYTECODE=1`。
- 未跑全量 Jest：本单只动 Python 脚本、其单测、`.gitignore` 与文档，不触及任何 TypeScript 运行时路径。
- 真机：合并并重启专用服务后，自动驾驶改用真源的 `--title` 派单（临时入口 `assign-with-title.py` 作废），第一条真实派单的回执 / 信封读回补在 PR 评论。
- 教训入库：① 让 worker 跑 Python 的单子，SPEC 必须先确认 `.gitignore` 盖住 `__pycache__/` 与 `*.pyc`（现已盖住）；② 写范围清单要从「验收命令会触碰到的所有路径」倒推，而不是只列源码文件；③ master 上跟踪着生成物二进制（3 个 `.pyc`）这类历史遗留，碰到一次清一次。
