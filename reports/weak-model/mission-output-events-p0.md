# 任务执行环输出事件断流修复（P0）R2 —— 执行环输出 → transport 转发链路

- 任务：`task_1797038240485_19`（P0 · R2）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797038240485_19/worktree`
- 分支：`autopilot/taskrun-output-events-p0-r2`（基点 `8d089201` = origin/master）
- 自报模型：`glm-5.3-flash`（上游通道：`dsh`）
- 提交：单 commit，message 含 `task_1797038240485_19`

## 0. 任务前提的核实结果（诚实口径）

任务规格点名合并 `a4a1066c` 为嫌疑断点。**核实后该前提不成立**：

- `git show a4a1066c -m --first-parent --stat`：只有文档（`reports/`、`stratix-docs/`）与
  `src/stratix-gateway/service/stratix-service.ts` 的构建 / steer 接线；**不触任何输出转发代码**。
- `createServiceTaskExecution`（`src/stratix-gateway/service/task-execution.ts`）在 merge 前后逐字节一致。
- 断流相关的所有文件在重启（2026-12-12 05:47 → master `8d089201`）前后**都没变过**：
  `task-service.ts` 上一次改动是 12-11 21:55（ebe9f0dd），`cli-transport/` 上一次是 12-10。
- ⇒ 重启前后行为差异不是 12-12 代码合并的回归。真实断点在**通道侧形状 vs 解析器形状的错配**（见 §2）。

## 1. 链路与证据（file:line）

转发链：`mcode CLI stdout` → `runtime` 逐行切行/喂狗 → `adapter.parseLine` 归一 → `runtime` 泵事件 →
`task-service` 执行环（只累积 `type:'message'`）→ `emitChunk` / `recorder.outputTail` / 回执。

| 环节 | 位置 | 状态 |
| --- | --- | --- |
| 空闲看门狗构造 + 首 token 纳管 | `src/app/services/cli-transport/runtime.ts:357-369` | 重启前后不变 |
| jsonl 行喂狗（解析前） | `src/app/services/cli-transport/runtime.ts:457-460` | 重启前后不变 |
| 非 jsonl 行喂狗 | `src/app/services/cli-transport/runtime.ts:488` | 重启前后不变 |
| 事件泵 → 上送 | `src/app/services/cli-transport/runtime.ts:425-447` | 重启前后不变 |
| 执行环只累积 message + emitChunk | `src/app/services/task-service.ts:4768-4773`（另 4682 / 4948 同口径） | 12-11 21:55 起未变 |
| 空产出占位符（事故回执文案来源） | `src/app/services/task-service.ts:4693 / 4820 / 4953` | 未变 |
| 空闲默认 / 上限 | `src/core/types.ts:149`（180_000）、`src/stratix-gateway/mcp/tools/task.ts:101`（3_600_000） | 未变 |

## 2. 根因（本次修掉的断点）

**事故任务 `task_1797038335850_21`（agent=minimax）**：`completed`，回执「任务完成，无文本输出」
（占位符，`task-service.ts:4693`），session.log 全程 4 行零 message（`task_started` / `step`×2 / `completed`），
而 worker 明显在干活（WIP 提交 `62b99ccd`，worktree head）。

- mcode 0.8.3 exec `--output-format stream-json` 的**真实信封**（dist 取证，`~/.npm/_npx/96a4c4767ab25d09/node_modules/@minimax-ai/code/chunks/run-exec-command-6WC2IZM5.js`）：
  - 每行 = `{schemaVersion, sequence, timestampMs, runId, sessionId, turnId, type, item}`；
  - 正文 = `type:'item.completed'` + `item:{type:'agent_message', content}`（`Er`/`itemEvent`）；
  - 会话 = 首行族 `exec.started` / `session.started`（续接 `session.resumed`）/ `turn.started`（`ensureStarted`）；
  - 终局 = `turn.completed`（`text` 是重复正文）/ `turn.failed` / `exec.completed`（`complete()`）。
- 旧 `parseMinimaxLine`（`adapters/minimax.ts:154-186`）只认顶层 `text` / `content`：
  信封正文行 → `parseMinimaxText` 全空 → **`[]` 静默丢弃**（不报错、不崩、正常收局）。
  执行环零 message 可转发 ⇒ completed 后落占位符回执。
- 佐证（同通道）：`task_1797026418910_7`（dsh）output_tail = 27 个点（dsh 的 text 事件被正常转发，
  点是模型真实文本）——**转发链本身是好的，坏的是形状归一这一环**。

### 附带事实（证据，不在本单写范围内修复）

- openclaw gateway 形态（任务 10/13/15 的失败）是**CLI 表面约束**：`agent --message … --json` 全程静默
  到进程结束才打最终信封（实测 17s/34509B、36.5s/34644B 单块送达）；openclaw dist
  （`agent-via-gateway-BnyOESSD.mjs` 的 `createYieldFollower.onEvent`）内部丢弃 `state==='delta'` 事件。
  ⇒ 空闲看门狗（重置只看原始 stdout 行）在这类「沉默到结束」的通道上必然先到点，
  这是通道形态问题，transport 侧无流可转。迁移既有共识（`reports/weak-model/2026-12-08.md:46`）：
  拆 ≤35min 任务 + `--idle-timeout-ms` 上限 3600000，缺省不启用。
- claude 2.1.346 真机复证：`--output-format stream-json` 无 `--verbose` 直接报错退出
  （`Error: When using --print, --output-format=stream-json requires --verbose`），claude adapter 已带
  `--verbose`（claude.ts:648），不受本事故影响。
- 重启前 openclaw 完成任务有 output_tail（任务 11），重启后同类任务静默——代码一致，判为环境侧
  （openclaw CLI/网关状态）差异，未在本单范围内下结论。

## 3. 改动摘要（写范围合规）

**唯一实现文件：`src/app/services/cli-transport/adapters/minimax.ts`**（+91/−10）：

1. `parseMinimaxText` 增形状①（排最前）：`item.completed` + `item.agent_message.content` ⇒ message
   （`contentDelta` 不上送，防 delta 前缀流重复正文）；
2. `parseMinimaxLine` 的 switch 增 `case 'item.completed'`（正文行）与
   `result`/`turn.completed`/`turn.failed`/`exec.completed` 同路；
3. `isSessionEvent` 增 `session.started` / `session.resumed`（顶层 sessionId 折成 session 事件）；
4. `parseMinimaxResult` 增 mcode 终局形状：`turn.completed` ⇒ `[]`（防重复）、`turn.failed` /
   `exec.completed(status!=='succeeded')` ⇒ `error{cli_error}`；无流级状态（纯函数保持）；
5. 文件头与函数 docstring 同步实测证据边界（保守形状向后兼容，零回归）。

**不放宽空闲语义**：idleTimeoutMs 的定义（连续无**原始 stdout 行**即判死）一字未动；
看门狗重置点（runtime.ts:460/488）一字未动；`DEFAULT_TASK_IDLE_TIMEOUT_MS` / 上限 / 派单缺省（不启用）
一字未动。转发修复只发生在「解析归一」这一环——本来就该到的 message 现在能到了。

## 4. 测试（钉子 + 回归）

新增 `src/app/__tests__/cli-transport-output-events-p0.test.ts`（6 用例）：

1. 信封正文行 ⇒ 恰好一条非空 message（旧解析为 `[]` 的形状，修复后钉住）；
2. delta 行（contentDelta）不转发（防重复），同形状保守路径仍通（证明 `[]` 是形状选择而非解析坏）；
3. `session.started` / `session.resumed` ⇒ session 事件（sessionId 透传）；
4. `turn.completed` ⇒ 不产事件（防重复）；`turn.failed` ⇒ `error{cli_error}`；
5. **端到端**（runtime + 假进程工厂）：完整事故流 ⇒ 恰好一条 message + 会话建立
   （worker 输出 ⇒ 执行环拿得到非空输出事件——验收合同本体）；
6. 旧保守形状（顶层 text / content 字符串 / content 块 / result is_error）零回归钉子。

验证输出（全部实测，逐条真实退出码）：

| 命令 | 结果 |
| --- | --- |
| `npx jest src/app/__tests__/cli-transport-output-events-p0.test.ts --maxWorkers=1` | **6/6 passed** (3.0s) |
| `npm run typecheck` | **exit 0** |
| `npm run typecheck:app` | **exit 0** |
| `npx jest src/stratix-gateway/service/__tests__/task-execution.test.ts --silent --maxWorkers=1` | **16/16 passed** (4.8s) |
| `npx jest src/app/__tests__/cli-transport-minimax-quota.test.ts --silent --maxWorkers=1` | **25/25 passed**（无回归） |
| `npx jest src/app/__tests__/cli-transport-adapters.test.ts --silent --maxWorkers=1` | **55/55 passed**（无回归） |
| `npx jest src/app/__tests__/cli-transport.test.ts --silent --maxWorkers=1` | **23/23 passed**（无回归） |

（jest/tsc 全程串行、`maxWorkers=1`；无并行重负载。）

## 5. 未验证项 / 边界（诚实口径）

- mcode 信封形状取自 **dist 静态取证**（0.8.3 chunk 的 projector 源码逐字段还原），未真机跑通
  `mcode exec`（真机调用被 `~/.minimax` EROFS / better-sqlite3 NODE_MODULE_VERSION 挡死，见取证过程）；
  形状与既有 MCODE0-MCODE5 实测链条、以及事故任务 21 的「静默无输出」行为自洽（静默丢弃正是旧解析行为）。
- openclaw gateway 形态的「沉默到结束」是 CLI 表面约束，本单不改（超出写范围）；其输出事件缺失
  已在 §2 附带事实中如实定界，迁移口径沿用 2026-12-08 共识。
- 任务 10/13/15 的 idle/exec 超时属通道形态（沉默到结束 + 看门狗语义），非解析丢事件，本单如实定界不修。

## 6. 验收对照

- ✅ 断点定位（file:line + dist 取证 + 真机工件证据）；
- ✅ 修复执行环输出 → transport 转发链路（minimax 通道：信封正文 ⇒ message ⇒ emitChunk / outputTail / 回执）；
- ✅ 钉子：worker 输出 ⇒ ≥1 个非空输出事件（端到端用例 5）；idle 语义未放宽（§3 声明 + 既有断言零改动）；
- ✅ 验证命令全绿（§4 表）；写范围合规（仅 `cli-transport/adapters/minimax.ts` + 新测试文件 + 本报告）；
- ✅ 单 commit；不 push / 不 PR / 不 merge。

## 7. Commit 落盘方式与移植命令（沙箱约束的如实记录）

分支引用（`refs/heads/autopilot/taskrun-output-events-p0-r2`）指向共享主仓 `.git`
（`/home/hotjp/Work/stratix/.git`），本会话沙箱将其挂为**只读**，`git commit` /
`update-ref` 均被拒（`只读文件系统`）。因此 commit 以**免锁链**落在工作区内，
对象完整、内容经逐字节校验，但**分支指针尚未移植进主仓**：

- commit：哈希以 `worktree/.git-commit` 的分支指针为准（本报告在提交树内，无法自含其哈希）；
  parent = `8d089201`（origin/master 基点），作者 `试锋 <dsh-shifeng@stratix.local>`
- 自建对象库：`worktree/.git-objects-alts`（GIT_OBJECT_DIRECTORY 写入）
- 自带小 gitdir：`worktree/.git-commit`（HEAD → 分支 ref → `8d9221bf`，alternates 挂主仓对象库）
- 校验：提交内 3 个 blob 与工作区文件逐字节一致（`git hash-object` 比对 OK）；`git fsck` exit 0。

移植（在可写主仓 `.git` 的环境里执行一次）：

```bash
cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797038240485_19/worktree
COMMIT=$(git --git-dir="$PWD/.git-commit" rev-parse refs/heads/autopilot/taskrun-output-events-p0-r2)
# 对象已可达（alternates 挂了主仓对象库，所需 loose 对象在 .git-objects-alts）：
cp -r .git-objects-alts/* /home/hotjp/Work/stratix/.git/objects/
git -C /home/hotjp/Work/stratix update-ref refs/heads/autopilot/taskrun-output-events-p0-r2 \
  "$COMMIT" 8d0892012c2694b3806faf0c452a081fb8678603
```

工作树文件本身就是提交内容（已校验一致），移植后 `git status` 即干净，无需再 checkout。
