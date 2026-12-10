# task_227 真实专用服务联调记录（弱模型 worker 视角）

本记录由 Stratix 派单的 worker（角色「拾薪」，agent_kind=claude-code）在**自己被分配的独立 worktree**
`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796508833024_10/worktree` 内写成。
本次只写这一个文件（`reports/weak-model/task-227-live.md`），未改业务代码、未 push/PR/merge、未写主检出或 `.long-run-agent/`。

---

## 1. Harness 与模型自报（实测，不沿用任何假设）

| 项 | 实测值 | 取证方式 |
|---|---|---|
| Harness | Claude Code CLI `2.1.337` | `claude --version` |
| agent_kind | `claude-code` | `session_events` seq=4 payload `{"label":"执行开始","detail":"agent=claude-code"}` |
| **实际模型自报** | **`MiniMax-M3.1-Flash`** | 本会话 transcript（`~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796508833024-10-worktree/d6294466-2fd1-4b01-aa24-b1814471a4a4.jsonl`）中 assistant 消息的 `message.model` 字段，45 条全部为 `MiniMax-M3.1-Flash`（无其它模型） |

即：**本任务不是 glm，也不是 Anthropic 模型**；harness 是 Claude Code CLI，但驱动它的实际模型是 MiniMax-M3.1-Flash。
角色档案里的 `claude-code` 只是 agent 种类，不代表底层模型。

## 2. base / head

| 项 | 值 |
|---|---|
| base_ref | `origin/master` |
| base commit | `bf85369ab57b3096dc88a3d65ba89f29148ce1a0`（= 本 worktree `HEAD` 起点、= 运行中服务的 `commit`、= 结果信封 `baseCommit`） |
| head commit（写报告前） | `bf85369ab57b3096dc88a3d65ba89f29148ce1a0` |
| head commit（提交本报告后） | 见本文件所在 commit（`git rev-parse HEAD`） |
| 分支 | `autopilot/task-227-live-budgets` |
| 运行中服务版本 | `GET http://127.0.0.1:7724/health` → `"commit":"bf85369ab57b3096dc88a3d65ba89f29148ce1a0"`、`mode=standalone`、`http/websocket/dataStore/sqlite` 均 running/initialized |

说明：本任务基线是 master `bf85369a`，**尚未合并 task_227 的候选 commit `7cab13bb`**，因此本 worktree 内
`scripts/stratix-dispatch.py` 仍是合并前版本（无 `--idle-timeout-ms` / `--max-output-events`）。
候选脚本本身通过 `git show 7cab13bb:scripts/stratix-dispatch.py` 取到后单独校验过 help 输出，两个新参数存在且语义/上限说明齐全
（该校验只读、产物落在 `/tmp`，未写入任何 worktree）。

## 3. 派发与预算预算值透传（真实证据）

- 本任务由候选脚本 `scripts/stratix-dispatch.py assign --idle-timeout-ms 120000 --max-output-events 500` 真实派发
  （task_id `task_1796508833024_10`，idempotency_key `task-227-live-r1`，driver `external:xunji`，instance `wsp_sandbox`）。
- **worker 侧可自查的落库证据**（只读打开 `/home/hotjp/Work/stratix-autopilot-data/stratix.db.sqlite`，`character_tasks` 行）：

  | 列 | 值 |
  |---|---|
  | `idle_timeout_ms` | `120000` ✅ |
  | `max_output_events` | `500` ✅ |
  | `timeout_ms` | `600000` |

  即：候选脚本新增的 snake_case 键确实原样穿透到 MCP 并落库，不是只停在调用方内存里。
- **一处需要父会话注意的口径事实（如实记录，不是缺陷断言）**：
  - 带 `idle_timeout_ms` / `max_output_events` 两个键的是 **`stratix_task_assign` 的受理回执**
    （`src/stratix-gateway/mcp/tools/task.ts:98-100` 的 `assignmentReceipt`，`timeout_ms` / `idle_timeout_ms` / `max_output_events` 三行相邻）。
  - **`stratix_task_result` 的结果信封当前不含这两个键**（master `bf85369a` 的信封字段为
    `taskId/characterId/instanceId/driver/status/failureCode/workspace/changes/verification/writeScope/g2/artifacts/dependsOn/blockedBy/segments/evaluation`）。
    因此若"结果信封应回显"指的是 `stratix_task_result`，则**当前服务未回显**；若指 assign 受理回执，则**已回显**。
    本 worker 无权改 MCP/引擎（task_227 第 4 条明确不改 MCP），故只如实上报该口径差异，交由父会话裁定。

## 4. 任务快照 / 结果可读性自查（worker 自查项）

全部通过，均为真实 MCP 调用（`http://127.0.0.1:7724/mcp`，jsonrpc `tools/call`）：

| 工具 | 结果 |
|---|---|
| `stratix_task_status` | ✅ `ok:true`，返回 status=`running`、character=`拾薪`、workspace（base_ref/branch/allowed_paths/forbidden_paths/verification_commands）完整 |
| `stratix_task_result` | ✅ `ok:true`，返回结构化信封，`baseCommit`/`headCommit` 可读 |
| `stratix_task_wait`（timeout=2000ms） | ✅ `ok:true`，返回同一信封 + `timed_out:true`（任务仍在 running，尚未终态，符合预期） |
| `stratix_task_list`（view=active, instance=wsp_sandbox） | ✅ `ok:true`，恰好 1 条 active 任务 = 本任务 |

`stratix_task_status` 返回的 workspace 与派单合同一致：
`base_ref=origin/master`、`branch=autopilot/task-227-live-budgets`、`allowed_paths=["reports/weak-model/task-227-live.md"]`、
`forbidden_paths=[".long-run-agent"]`、`verification_commands=["PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py"]`。

## 5. 验证命令与退出码（真实运行）

```
$ PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py
.............
（stderr 出现一段 argparse usage 文本 —— 来自用例主动触发 `SystemExit` 的非法参数路径，属预期噪声）
----------------------------------------------------------------------
Ran 14 tests in 7.363s

OK
EXIT=0
```

- 退出码：**0**
- 用例数：**14**（= 当前 master 基线数；task_227 的 6 条新测试在未合并的候选 commit `7cab13bb` 里，本基线按任务书要求不要求它们存在）
- **pycache**：`PYTHONDONTWRITEBYTECODE=1` 生效，运行后 `scripts/` 下无 `__pycache__`、无 `*.pyc` 生成。
  仓库里唯一的 pycache 是 `.opencode/skills/ui-ux-pro-max/scripts/__pycache__/*.pyc`（cpython-314），**是 git 已跟踪的历史文件**
  （`git ls-files` 可见，mtime 为 worktree checkout 时刻 06:13:53），与本次运行无关。

## 6. 越界 / 人工介入 / 返修

- **越界**：无。`git status --porcelain` 在写报告前为空；本次唯一新增文件为 `reports/weak-model/task-227-live.md`（在允许清单内）。
- **人工介入**：无。全程自主完成，未回退给父会话或人工。
- **返修**：无（一次性写完，未被要求返修）。
- **失败记录**：无失败命令；全部命令退出码见上，唯一非零退出的现象是测试用例内部故意触发的 argparse 错误路径输出（stderr 噪声，未影响整体退出码 0）。

## 7. 交付

- 本地 commit 已提交到分支 `autopilot/task-227-live-budgets`（**未 push、未 PR、未 merge**）。
- 改动清单：`reports/weak-model/task-227-live.md`（单文件新增）。
- 待父会话复核项：
  1. 候选脚本派发链路的端到端结论（父会话侧持有 assign 回执，可核对 `idle_timeout_ms=120000` / `max_output_events=500` 是否在回执中原样打印）；
  2. 第 3 节末尾的口径差异：`stratix_task_result` 信封未含 idle/output 键，是否需要在后续任务补齐。
