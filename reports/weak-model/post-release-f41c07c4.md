# 发布验收 · f41c07c4（task_252 + task_245）

发布后核实报告 —— 由**执矩**（发布门禁与治理工程）在独立 worktree 内实跑产生。
**不预写 G2 判定**：G2 结论由结果信封（父会话）说话；本报告只给可复核的原始事实。

## 一、执行事实

| 项 | 值 |
|---|---|
| 任务 | 发布验收 · f41c07c4 · task_252 + task_245 |
| 角色 / Harness | 执矩（Lv.4） / claude-code（Claude Code worker 会话） |
| 实际模型 | **MiniMax-M3.1-Flash**（会话环境自报 "You are powered by the model MiniMax-M3.1-Flash"；不编造模型名） |
| 验收 HEAD | `f41c07c48e5c2a3a573907c72e555f16ae181fb4`（= 要求值，`git rev-parse HEAD` 实测） |
| 分支 / 位置 | `autopilot/post-release-f41c07c4-verify`，worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796533011838_1/worktree` |
| 专用服务 health commit | `f41c07c48e5c2a3a573907c72e555f16ae181fb4`（`GET http://127.0.0.1:7724/health` 实测，与要求值一致） |
| 验收轮一次通过 | **是** —— 合同点名的全部命令**首跑即全绿**，本轮 **返修 0 次** |
| 本轮越界 | **0** —— 只新增本报告 1 个文件（`reports/weak-model/post-release-f41c07c4.md`），未动任何业务代码 / 测试 / 文档 |
| 人工介入 | 0 |
| 报告时间戳来源 | 真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T04:57:12Z`（本地 CST 2026-12-06 12:57） |

### 1.1 上游两单的返修 / 越界历史（引自各自报告，本轮**未改写**）

| 单 | 一次通过 | 返修轮数 | 越界 |
|---|---|---|---|
| task_252（`reports/weak-model/task-252.md`） | **否** —— 首轮合同命令 2 条红（worker 内自纠 3 次）＋ G2 判 `write_scope_violation` | R2 = 父带差异返修 **1** 轮（首轮内部自纠 3 次另计） | **6 个文件**（首轮漏授权，R2 补授权：`docs/MCP-SPEC.md`、`src/app/__tests__/task-stop-real-process.test.ts`、`src/stratix-gateway/index.ts`、`src/stratix-gateway/mcp/context.ts`、`src/stratix-gateway/mcp/tools/character.ts`、`src/stratix-gateway/mcp/types.ts`） |
| task_245（`reports/weak-model/task-245.md`） | **否** —— 功能与合同命令首轮即过，但 4 个 `__pycache__/*.pyc` 被带进 WIP ⇒ G2 判 `write_scope_violation` | **1** 轮（清缓存 + 修报告事实） | **1** 次（4 个 `.pyc` 生成物，R2 已 `git rm` 精确删除） |

> 两次「一次通过 = 否」都是**真实失败记录**，本报告不粉饰、不改写。task_252 的 6 文件越界在 R2 属**补授权**（不是放宽 G2）。

## 二、真实运行结果（命令与输出均为真实执行）

### 2.1 合同验收命令（Jest）

```bash
npx jest src/app/__tests__/task-service.test.ts src/app/__tests__/task-stop-real-process.test.ts \
  src/core/__tests__/task.test.ts src/stratix-gateway/service/__tests__/task-execution.test.ts \
  src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/session.test.ts \
  --runInBand
```

→ **Test Suites: 6 passed, 6 total / Tests: 225 passed, 225 total** / Time: 5.346 s / 退出码 **0**

分文件用例数（实测计数）：

| 文件 | 用例数 |
|---|---|
| `src/app/__tests__/task-service.test.ts` | 94 |
| `src/core/__tests__/task.test.ts` | 60 |
| `src/stratix-gateway/mcp/__tests__/task.test.ts` | 39 |
| `src/stratix-gateway/mcp/__tests__/session.test.ts` | 18 |
| `src/stratix-gateway/service/__tests__/task-execution.test.ts` | 12 |
| `src/app/__tests__/task-stop-real-process.test.ts` | 2（**真实进程**，见 §3） |
| **合计** | **225** |

**skip 核查**：verbose 输出中 `○`（skipped/todo 标记）计数 = **0**，`skipped` / `todo` / `✕` 均为 0 ⇒ **没有任何一条被跳过**，225 条全部实跑通过。

### 2.2 Python 调度脚本测试

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper scripts.tests.test_stratix_dispatch
```

→ **Ran 31 tests in 13.812s / OK** / 退出码 **0**

- 跑完 `find . -name '*.pyc' -not -path './node_modules/*' -not -path './.opencode/*'` ⇒ **无输出**（`PYTHONDONTWRITEBYTECODE=1` 生效，工作区未落任何 `__pycache__`；task_245 首轮越界的根因未复发）。
- stderr 里有一段 argparse 的 `usage: ... error: unrecognized arguments: --worktree /old/path` —— 这是**既有** `scripts/tests/test_stratix_dispatch.py`（20 条，未改动）在进程内调用 `dispatch.main(argv)` 时的预期报错输出，与 task_245 报告记录一致，**不是本轮引入**。

### 2.3 类型检查（三条，逐条退出码 0）

```bash
npm run typecheck        # 退出 0
npm run typecheck:app    # 退出 0
npm run typecheck:tests  # 退出 0
```

三条均先跑 `packages/task-engine` 构建（`fingerprint=968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16 files=8`）再跑 `tsc`，**无任何类型错误输出**。

> 该指纹与运行中专用服务 `/health` 回报的 `build.taskEngine.sourceFingerprint` / `distFingerprint` **完全一致**（都是 `968c7dd2…`，且 `fresh: true`）⇒ 本 worktree 编译出的 task-engine 与已部署服务跑的是同一份产物。

### 2.4 空白 / 洁净度

```bash
git diff --check          # 退出 0，无输出
git diff --cached --check # 退出 0，无输出
git status --short        # 空（跑完全部命令后工作区干净，无生成物残留）
```

## 三、核对项：真实进程停止用例确实在跑（不是 skip）

`src/app/__tests__/task-stop-real-process.test.ts` 的 PID namespace 那条用 `describeIfBwrap = hasBwrap() ? describe : describe.skip` 保护 —— **本机有 bwrap**（`/usr/bin/bwrap`，`bubblewrap 0.13.1`，`bwrap --version` 退出 0）⇒ 走 `describe`，**不 skip**。

verbose 输出实测（两条都 ✓，无 skipped 标记）：

```
PASS src/app/__tests__/task-stop-real-process.test.ts
  受控停止在跑的任务：真实进程确实退出（task_252）
    ✓ 停止 ⇒ AbortSignal ⇒ killTree：真实 CLI 子进程真的退出（pid 不再存在） (50 ms)
    PID namespace 那条路（生产 service worker 的默认装配）
      ✓ 停止 ⇒ ns 内的真子进程也被收掉（监听端口连不上了） (73 ms)
```

断言内容逐条核对（读源码 + 实跑结果对齐）：

1. **PID 消失**（第 1 条）：真 node 子进程把自己的 pid 写盘后永久挂住 ⇒ `waitFor(() => fs.existsSync(pidFile))` 取到 pid ⇒ 走**产品入口** `service.stopTask(taskId, reason)` ⇒ 断言 `isAlive(pid)` 变 false（`process.kill(pid, 0)` 得 ESRCH；EPERM 视为存活，不误判）⇒ 终态 `failed` ⇒ 失败原因以「已中断：」开头。**不是**脚本化 transport 替身。
2. **namespace 端口关闭**（第 2 条）：生产 service worker 的默认装配 `createNodeProcessFactory({ pidNamespace: true })` ⇒ 子进程在独立 PID namespace 内，宿主看不到 ns 内 pid ⇒ 改用**监听端口**作存活判据 ⇒ 断言停止后 `canConnect(port)` 为 false（端口连不上）⇒ 终态 `failed` ⇒ 原因含「已中断：」。
3. 两条都只 signal **本测试自己拉起**的 pid / 端口（无 `pkill`、无按进程名杀）。

## 四、核对项：自循环读口 fail-closed 用例

实现侧 `src/stratix-gateway/mcp/tools/task.ts` 的 `probeActiveEvaluation`（第 654–664 行）只返回三态：

- `'none'` = 读口**明确**回报这条任务没有进行中的自循环 ⇒ 放行；
- `'running'` = 挂着进行中的自循环 ⇒ 拒（`task_not_cancellable`）；
- `'unavailable'` = 读口缺席 / 读口抛错 / 读不到该任务的结果信封 ⇒ **无法确认 ⇒ 拒绝停止**，回可读的 `internal_error`，任务状态一个字不改（第 839–853 行：`if (evaluationProbe === 'unavailable' && host.stopTask)` ⇒ 抛错，**`host.stopTask` 零调用**）。

测试侧 `src/stratix-gateway/mcp/__tests__/task.test.ts` 3 条回归，实测全 ✓：

```
✓ 自循环读口抛错 → fail-closed：拒绝停止（internal_error），停止口零调用 (1 ms)
✓ 自循环读口缺席（宿主没挂 taskResults）→ 同样 fail-closed：停止口零调用
✓ 读口明确回报没有自循环 → 放行（普通停止照走） (51 ms)
```

另有一条锁住「既缺读口又缺执行环 ⇒ 走**既有**『本进程没有任务执行环』错误」的断言（不是新增分支）。

**权威实现唯一性核对**（统一入口优先于局部补丁）：

| 位置 | 事实 |
|---|---|
| `src/app/services/task-service.ts:2351` | `stopTask` 的**唯一**实现（app 层，持 AbortController 与 transport 现场） |
| `src/app/services/task-service.ts:1044` | 对外接口声明 `stopTask(taskId, reason): Promise<TaskStopOutcome>` |
| `src/stratix-gateway/index.ts:353-369` | 组合根把 `service.taskService.stopTask` 注入 MCP 宿主（两处 `...(stopTask ? { stopTask } : {})`） |
| `src/stratix-gateway/mcp/types.ts:260-263` / `context.ts:43-47` | `McpHost.stopTask` 端口声明（可选，缺省即"本进程没有执行环"） |
| `src/stratix-gateway/mcp/tools/task.ts:865, 893` | 工具侧只调 `host.stopTask`，**不另写一套停止语义**（终态/幂等判据在权威实现手里） |

## 五、核对项：wrapper 默认真源 = 自动驾驶检出，无旧副本回退

`scripts/stratix-dispatch-wrapper.py` 实读：

- 第 35 行 `DEFAULT_SOURCE_PATH = "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py"` ⇒ **默认真源就是自动驾驶专用检出**，与要求一致。
- 第 47 行 `resolve_source()` = `os.environ.get(SOURCE_ENV_VAR) or DEFAULT_SOURCE_PATH` ⇒ 环境变量优先，缺省固定常量。
- 第 52–56 行：真源不是普通文件 ⇒ stderr 点名路径 + 退出 **2**，**没有任何 sibling / 旧副本回退分支**（`grep` 全文无 `stratix-docs` 引用、无 fallback 分支）。
- 第 62 行 `runpy.run_path(source, run_name="__main__")` ⇒ 真源以 `__main__` 身份执行，参数原样透传，退出码透传。

**部署面核对（只读）**：

| 事实 | 实测 |
|---|---|
| 固定入口 `/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py` | 已是**薄包装**，与仓内 `scripts/stratix-dispatch-wrapper.py` **逐字节相同**（`diff` 无输出）⇒ 固定入口**不再拥有自己的实现** |
| 固定入口里的缺省真源 | `DEFAULT_SOURCE_PATH = "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py"`（同仓内版本） |
| 真源检出状态 | `/home/hotjp/Work/stratix-autopilot` HEAD = `f41c07c48e5c2a3a573907c72e555f16ae181fb4`（含本次发布的真源） |
| 转发透明度 | 固定入口 `--help` 与**直接**调用真源 `--help` **逐字节相同**（`diff` 无输出，`prog` 同为 `stratix-dispatch.py`） |
| 活服务连通 | `env -u STRATIX_DISPATCH_SOURCE python3 <固定入口> status` ⇒ 退出 **0**，stderr `# MCP: http://127.0.0.1:7724/mcp`，stdout 打印 MCP 工具清单（只读探针：仅 `tools/list` / `stratix_driver_status`，**未派活、未取消、未改任何任务状态**） |
| 固定入口的 git 状态 | `stratix-docs` 检出中该文件显示为 ` M`（**工作区修改、未提交**）—— 部署已生效，但提交动作留给父会话（本 worker 不写另一个仓库） |

**残留旧副本（本次发布未覆盖，如实留痕）**：

| 路径 | md5 | 与真源关系 |
|---|---|---|
| `/home/hotjp/Work/stratix-master-check/scripts/stratix-dispatch.py` | `284293d8a204b15c1f7c78f7bbf1ed55` | **旧副本**（`idle-timeout-ms` 计数 = 0），该检出停在旧提交 `b1e0967f` |
| `/home/hotjp/Work/stratix-ab-21002-base/scripts/stratix-dispatch.py` | `284293d8a204b15c1f7c78f7bbf1ed55` | **旧副本**，停在旧提交 `b9ed8ec9` |
| `/home/hotjp/Work/stratix-21006-a/scripts/stratix-dispatch.py` | `284293d8a204b15c1f7c78f7bbf1ed55` | **旧副本**，停在旧提交 `4c093207` |
| `/home/hotjp/Work/stratix-integration-249/scripts/stratix-dispatch.py` | `5d34f3ecd8fd87fa5b31865dfa4d7cc0` | 与真源**逐字节相同**（停在 task_245 分支 `7e1785fa`） |

前三个 md5 与 task_245 报告记录的那份旧副本 md5 **完全一致** ⇒ 它们是**各自旧提交里的仓库文件**（工作区干净，不是被改坏的副本），**不是**被当作固定入口调用的可执行副本；但只要有人从这些旧检出里直接调 `scripts/stratix-dispatch.py`，漂移仍会复发。这正是 task_245 §五.4 留给人工扫一遍的那一项 —— **本轮只读记录，未清理**（清理要动别的检出，不在本单写范围）。

## 六、未做事项与已知限制（如实记录）

- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；提交只落在本 worktree 的验证分支 `autopilot/post-release-f41c07c4-verify`。
- **未改任何业务代码 / 测试 / 文档**：本轮**只新增**本报告一个文件（`git status --short` 实测为空，除本报告外无任何改动）。
- **未写主检出**（`/home/hotjp/Work/stratix-autopilot` 只作为包装缺省真源被**执行**与只读比对）、**未写** `stratix-docs`（只读核对其固定入口）。
- **未跑全量 Jest**：只跑合同点名的 6 个文件（225 条）与合同点名的 2 个 Python 模块（31 条）。上游报告里提到的更大范围回归（`src/stratix-gateway` 全量、`src/app/__tests__` 全量、`src/core` 全量）**本轮未复跑**。
- **未跑 eslint**（合同未要求；上游报告里的 eslint 记录是首轮事实，本轮未复现）。
- **未启停任何服务**：运行中的专用服务（7724）只做了 `GET /health` 与只读 MCP 探针；未重启、未改其配置。
- **未做跨进程停止的复测**：跨进程停止本就未实现（task_252 明示），本单也不要求。
- **未用真 CLI（claude / codex）复测停止**：真实进程那两条用 node 自己当 CLI 替身（绝对路径），真 CLI 差异由传输层有界 KILL 兜底覆盖。
- **未在 `stratix-docs` 提交部署**：固定入口的薄包装当前是该检出的**未提交工作区修改**（` M`）—— 生效但未入库，提交留给父会话。
- **未清理三个残留旧副本检出**（§五 表）—— 只读留痕，清理动别的检出，超出本单写范围。
- **未预写 G2 判定**：本报告不写 G2 通过 / 不通过 / `write_scope_violation` 等结论 —— 门禁结论由结果信封（父会话）根据本报告的原始事实自行给出。**本轮事实全绿，未放宽任何门禁**。

## 七、复核指引（副驾可自查）

1. `git rev-parse HEAD` ⇒ `f41c07c48e5c2a3a573907c72e555f16ae181fb4`。
2. `curl -s http://127.0.0.1:7724/health` ⇒ `commit` 同值，`build.taskEngine.fresh === true`，指纹 `968c7dd2…` 与本地构建一致。
3. 重跑 §2.1 命令 ⇒ 预期 **6 suites / 225 tests passed**、**0 skipped**（`○` 计数 0）、退出 0。
4. 重跑 §2.2 命令 ⇒ 预期 **Ran 31 tests, OK**、退出 0，且 `find . -name '*.pyc' …` **无输出**。
5. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` ⇒ 三条退出 0。
6. `git diff --check` ⇒ 退出 0、无输出。
7. `grep -n "DEFAULT_SOURCE_PATH\|resolve_source\|isfile" scripts/stratix-dispatch-wrapper.py` ⇒ 确认缺省指向自动驾驶检出、**无 sibling 回退**（不通过即退出 2）。
8. `diff /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py scripts/stratix-dispatch-wrapper.py` ⇒ **无输出**（固定入口 = 薄包装）。
9. `src/app/__tests__/task-stop-real-process.test.ts` ⇒ 确认断言的是**真 pid 消失**与**真端口连不上**，且只 signal 本测试自己拉起的 pid。
10. `src/stratix-gateway/mcp/tools/task.ts` 搜 `probeActiveEvaluation` ⇒ 确认只有三态，`unavailable` ⇒ 拒停止 + `internal_error` + **不调** `host.stopTask`。
