# mission_1796617930506_135 —— 调度入口 `stratix-dispatch.py` 增 `--mission-id` 透传

## 执行事实

- 任务：编组任务 `mission_1796617930506_135`（P0）—— 给 `scripts/stratix-dispatch.py` 的 `assign`
  子命令补一个 `--mission-id` 入口，把任务挂到编组任务上（MCP 侧 `stratix_task_assign` 已支持
  `mission_id`）。不改 MCP 侧 `src/stratix-gateway/mcp/tools/task.ts`，不改其它参数与等待逻辑。
- **实际模型 / Harness：MiniMax-M3.1-Flash**（Claude Code worker 会话，会话自报的模型标识口径）。
  **未从 API 响应体回读模型标识** —— 若父会话要求「以回读为准」，这一项请按 unknown 处理。
  附一条环境事实：本会话环境变量里 `CLAUDE_CODE_SUBAGENT_MODEL=glm-5.3-flash`（配置口径），
  与会话实际模型标识不一致；本报告以会话实际标识为准，不采用该配置值。
- **返修轮数 = 0**（本 worker 未收到任何合同返修；本轮实现过程中没有出现红灯 ——
  新测试与实现一次写完，第一次跑即绿；「验证」段是真实输出）。
- **一次通过率：待父会话复核**（本 worker 不预写结论）。worker 侧事实：合同点名的 5 条验收命令
  本轮实跑**全绿**（真实输出见「验证」段），最终判定归父会话。
- **写范围外改动文件数 = 0**。提交前 `git status --porcelain` 实测（详见「写范围」段）——
  受版本控制的改动只有合同授权的 2 个文件 + 1 份新建报告。
- 工作位置（本轮 worktree，**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**、
  未碰 `.long-run-agent`）：
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796618154059_10/worktree`，
  分支 `autopilot/mission-dispatch-mission-id`，基线 commit `a1a2cab0`。
- 提交：本轮**一个** commit（message 含 `mission_1796617930506_135` 与 `--mission-id`；哈希见
  `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-07T04:39:07Z`
  （验证命令跑完那一刻取的）。
- 纪律项：未改依赖 / 未改 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；
  未跑全量 Jest（本单只涉及 Python 脚本，Jest 与本单无关，且合同未要求）。

## 写范围

| 文件 | 改动 |
|---|---|
| `scripts/stratix-dispatch.py` | 改（唯一被改的源文件） |
| `scripts/tests/test_stratix_dispatch.py` | 改（**只增不改**：既有 27 条用例一条断言都没动） |
| `reports/weak-model/mission-dispatch-mission-id.md` | 新建（本报告） |

提交前 `git status --porcelain` 实测：

```
 M scripts/stratix-dispatch.py
 M scripts/tests/test_stratix_dispatch.py
?? reports/weak-model/mission-dispatch-mission-id.md
```

三条全部在合同写范围内 ⇒ **越界文件数 = 0**。

## A–C 逐条「做了什么」（关键行号）

### A. `--mission-id` 参数（`scripts/stratix-dispatch.py`）

- **文件头用法说明**：第 8 行，assign 那行的 `[--title TITLE]` 后面补上 `[--mission-id ID]`
  （独占一行续行，避免把 `--allowed-path` 那行挤成超长行）。
- **文件头参数说明区**：第 36–43 行，新增「编组任务（仅 assign 生效；缺省不发送，保持公开默认）」一段，
  写明口径：trim 后 1..128 码点（Unicode code point，不是 UTF-16 单元）、单行（不含回车 / 换行）、
  给了就 trim 后原样透传给 MCP 的 `mission_id`（脚本不替 MCP 判断这个 id 存不存在）、
  缺省不发送 → 请求体里**不出现** `mission_id` 键、非法值派单前零副作用拒收。
  （这里刻意写「回车 / 换行」而不是 `\r / \n`：模块 docstring 是普通字符串字面量，
  `\r` / `\n` 会被 Python 解释成真实控制字符、污染 argparse 的 description 折行。）
- **常量**：第 75–76 行 `MAX_MISSION_ID_CODE_POINTS = 128`（紧跟 `MAX_TITLE_CODE_POINTS = 80` 之后，
  注释写明这是脚本侧本地门禁，MCP 侧另有 `mission_not_found` 存在性校验）。
- **校验函数**：第 126–151 行 `mission_id_text(value: str) -> str`，口径与 `title_text`
  **逐条对应**（docstring 里显式写了这一句「口径逐条对应 title_text」）：
  1. `strip()` 后非空 → 否则 `argparse.ArgumentTypeError`「不能为空（--mission-id 要么不给，要么给一条非空编组任务 id）」；
  2. **原值**不含 `\r` / `\n` → 否则「不能含换行（--mission-id 是一行 id；展开的内容请写进 prompt 正文）」；
  3. `strip()` 后 `len(trimmed) > 128` → 否则「不能超过 128 码点（收到 N 码点）」
     （Python 的 `len(str)` 就是 Unicode 码点数，不是 UTF-16 单元）；
  4. 返回 `strip()` 后的值 —— 调用方原样透传，脚本不替 MCP 判断 id 存不存在。
- **argparse 参数**：第 373–379 行 `ap.add_argument("--mission-id", type=mission_id_text, metavar="ID", ...)`，
  help 文本写明：128 码点上限、把任务挂在这条编组任务上（id 须来自 `stratix_mission_create` 回执）、
  给了就 trim 后原样透传给 MCP 的 `mission_id`、任务 completed 时该编组任务自动收尾、
  缺省不发送（请求体不出现 `mission_id` 键）、空 id / 含换行 / 超 128 码点在派单前直接拒绝（零副作用）。
- **「只适用于 assign」循环**：第 408–413 行，循环元组里加了 `("--mission-id", a.mission_id)` ——
  `status` / `result` 带 `--mission-id` ⇒ `ap.error("--mission-id 只适用于 assign")`，退出码 2。
  该循环在 `discover()` 之前，因此是零副作用拒收。

### B. 请求体（同文件）

- 第 479–482 行：`if a.mission_id is not None: args["mission_id"] = a.mission_id`
  —— 只在显式提供时放进请求体；不给则请求体里**不出现** `mission_id` 键。
  位置紧跟 `--title` 那段之后，两条口径一致。
- **未动**的：`--title` 的全部行为（类型、metavar、help、透传逻辑）、
  预算参数（`--idle-timeout-ms` / `--max-output-events`）的门禁与顺序、
  `wait_until_terminal` 等待逻辑、assign 回执的输出格式（**没有**新增 `mission_id:` 摘要行 ——
  合同 B 要求「输出格式一律不动」）、`status` / `result` 分支、MCP 侧 `task.ts` 一个字没改。

### C. 测试（只增不改，`scripts/tests/test_stratix_dispatch.py`）

既有 27 条用例**一条断言都没动**（`git diff` 里既有部分只有上下文行，无 `-` 行），
在第 578 行起追加 7 条（与 `--title` 那六条同结构）：

| 行号 | 用例 | 对应合同 C 条款 |
|---|---|---|
| 580 | `test_assign_passes_trimmed_mission_id_verbatim` | C-1 前半：两侧带空白 → 请求体 `mission_id` == trim 后的原值 |
| 594 | `test_assign_mission_id_changes_nothing_else_in_the_request_body` | C-1 后半：除 `mission_id` 键外与不带时的请求体**深相等**（`dict` 逐键相等） |
| 614 | `test_assign_omits_mission_id_key_by_default` | C-2：不给 ⇒ 请求体里没有 `mission_id` 键 |
| 627 | `test_mission_id_accepts_128_code_points_of_emoji` | C-3 的正向半边：128 个 emoji 合法（= 128 码点，不是 256 个 UTF-16 单元） |
| 641 | `test_invalid_mission_ids_exit_before_any_mcp_call` | C-3 的负向半边：空串 / 纯空白 / 含换行 / 129 个 ASCII / 129 个 emoji ⇒ 退出码 2，且 `discover` **未被调用**、`server.calls == []`（不 discover、不 driver_claim、不建单） |
| 665 | `test_mission_id_is_rejected_for_non_assign_commands` | C-4：`status` / `result` 带 `--mission-id` ⇒ 退出码 2 |
| 678 | `test_mission_id_help_documents_semantics_and_code_point_cap` | C-5：宽度 40 / 60 / 80 / 120 下都能看到 `--mission-id` 与「128 码点」 |

C-3 的 129-emoji 用例证明按**码点数**而非 UTF-16 单元计数；127/128/129 的边界由
「128 emoji 合法」与「129 emoji 拒收」两条夹住。

## 验证（全部真实执行，按合同顺序）

1. `python3 -m unittest discover -s scripts/tests -p 'test_stratix_dispatch.py' -v`
   → `Ran 34 tests in 25.454s` / `OK`（exit 0）。基线是 27 条（改动前实跑 `OK`），本轮 +7 条。
   新增 7 条逐条 `... ok`：`test_assign_passes_trimmed_mission_id_verbatim`、
   `test_assign_mission_id_changes_nothing_else_in_the_request_body`、
   `test_assign_omits_mission_id_key_by_default`、
   `test_mission_id_accepts_128_code_points_of_emoji`、
   `test_invalid_mission_ids_exit_before_any_mcp_call`、
   `test_mission_id_is_rejected_for_non_assign_commands`、
   `test_mission_id_help_documents_semantics_and_code_point_cap`。
   既有 27 条（含 `--title` 六条与预算参数四条）**全部仍 ok**。
2. `python3 -m unittest discover -s scripts/tests -p 'test_stratix_dispatch_wrapper.py' -v`
   → `Ran 11 tests in 0.416s` / `OK`（exit 0）。wrapper 指向真源、真源缺失不回退旧副本、
   退出码/stdout/stderr 保留等 11 条全绿（本单未改 wrapper，wrapper 走真源 `--help` 的那条会
   顺带覆盖到新参数）。
3. `python3 scripts/stratix-dispatch.py assign --help | grep -n -- "--mission-id"`
   → exit 0，命中 4 行：
   ```
   10:                           [--mission-id ID] [--origin {mcp,agent,script}]
   18:[--mission-id ID] --allowed-path PATH [--allowed-path PATH ...] [--forbidden-
   32:driver_claim、不建单不派活）。 编组任务（仅 assign 生效；缺省不发送，保持公开默认）： --mission-id
   71:  --mission-id ID       128 码点上限的编组任务 id（trim 后 1..128
   ```
   （第 10/18 行是 usage 与文件头说明区，第 71 行是参数自身的 help。）
4. `python3 scripts/stratix-dispatch.py status --mission-id mission_x; echo "exit=$?"`
   → 打印 usage 后：
   ```
   stratix-dispatch.py: error: --mission-id 只适用于 assign
   exit=2
   ```
   **未用管道**（管道会取到末端退出码）。退出码 2 符合预期。
5. `git diff --check` → 无输出，exit 0（无行尾空白 / 空白错误）。

补充确认（不属于合同清单，为让父会话能直接复核）：
- `python3 -m py_compile scripts/stratix-dispatch.py scripts/tests/test_stratix_dispatch.py` → 无输出，exit 0。
- `git diff -- scripts/stratix-dispatch.py` 逐行读过：改动只落在
  「文件头用法/参数说明区 + 常量 + `mission_id_text` + argparse 参数 + 非 assign 门禁元组 + 请求体组装」六处，
  `--title` 与其它逻辑一字未动。
- `git diff -- scripts/tests/test_stratix_dispatch.py` 逐行读过：**无 `-` 行**（既有断言零改动），
  只有 `+` 新增的 7 条用例与 1 行注释分隔。

## 未验证项（如实写明）

- **真机验证未做**：「挂上 `mission_id` 的任务 completed 后，该编组任务相位自动变为 `done`」
  这条端到端链路**本 worker 未做** —— 需要真实 Gateway 服务 + 真实编组任务名册，
  合同已明确划给父会话在专用实例上做。本 worker 只验证到「脚本把 `mission_id` 原样透传进
  `stratix_task_assign` 的请求体」这一层，**没有**验证 MCP 侧 `mission_not_found` 拒收、
  也**没有**验证任务终态回报与编组任务相位变化。
- **MCP 侧未改也未跑**：`src/stratix-gateway/mcp/tools/task.ts` 一个字没改
  （合同明令不改）；其 `mission_id` 存在性先验（`mission_not_found`）与
  `optionalStringOrNull` 的行为**只读过代码、未实跑**。
- **未跑全量 Jest**：本单只改 Python 脚本与 Python 单测，Jest 覆盖不到这两个文件；
  父会话合并后若要跑全量，由父会话负责。
- **未做真实 `assign` 派单**：本 worker 的 `assign` 验证全部打在测试内的 mock MCP 服务器上
  （`scripts/tests/test_stratix_dispatch.py` 的 `MockMcpServer`），**没有**向真实 MCP 派过单，
  也没有占用任何 driver。
- **id 存在性不在脚本职责内**：脚本按合同只做本地格式校验并原样透传；
  「这个 id 存不存在」由 MCP 侧裁决，脚本侧无对应断言（也**不该**有）。
- 本单**没有新增依赖、没有改 lockfile**。

---

## 父会话复核（寻迹，2026-12-07 12:41–12:46）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`，3 个改动文件全在写范围内）、人工介入 0 次。通道 Claude Code（worker 自报模型标识见上）。派单 12:35:53 → 终态约 12:40，约 5 分钟。
- Stratix 门禁实测（G2，专用实例 a1a2cab0）：三条验收命令退出码全 0（`test_stratix_dispatch.py` 34 条、`test_stratix_dispatch_wrapper.py` 11 条、`git diff --check`）。
- 父会话实跑（集成分支 `autopilot/mission-dispatch-mission-id-final` = `origin/master a1a2cab0` + 单提交 `da625d01`）：两套 unittest 各 OK（34 + 11）；`assign --help` 能看到 `--mission-id`；`status --mission-id mission_x` ⇒ `--mission-id 只适用于 assign`、退出码 2；129 码点的 id ⇒ `不能超过 128 码点`、退出码 2（派单前拒收）；`git diff --check` 0；**全量 jest：492 套通过（1 套既有 skip）、7821 条通过、19 条既有 skip、0 失败**（本单只动 Python 脚本与其单测，TS 零改动，按门禁留证）。
- 合同核对：A（`MAX_MISSION_ID_CODE_POINTS = 128`、`mission_id_text` 与 `title_text` 逐条同口径、argparse 可选参数、非 assign 拒收）✓；B（只在显式提供时放进请求体，其它参数与等待逻辑未动）✓；C（透传且其它字段不变 / 缺省不带键 / 非法值零副作用 / 非 assign 拒收 / help 文案）✓。
- **真机验收（编组任务自动收尾）**：本单的任务 `task_1796618154059_10` 挂着 `mission_id = mission_1796617930506_135` 派出；任务 completed 的同一拍 `stratix_mission_status` 读回 `phase = done`、`task_totals = {total: 1, completed: 1}` —— 「挂 mission 的任务 completed 后该编组任务相位变为 done」在专用实例上成立。此时用的是 workspace 里的临时副本透传 `--mission-id`；本 PR 合并后真源自带该参数，副本即可删除。
- **如实说明一个语义缺口**：编组任务在 worker 任务 completed 时就变 `done`，而父会话的复核与合并发生在其后 —— 也就是说「编组任务 done」不等于「已合并进 master」。本轮复核通过所以无碍；若复核不通过，按现行口径要另建「（R2 返修）」编组任务。队列里已有 mission_1796617843257_126（任务失败不应直接取消编组任务）在处理这一族语义。
