# task_255（R1）—— 开机对账补「孤儿 queued 行」（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_255（R1）` —— 在**开机对账**这条唯一受控通道里补「孤儿 queued 行对账」：
  角色不存在、或所属副本已不存在的**排队**任务，落既有 `failed` 终态并写可读原因；
  角色与副本都在的排队任务**一个不碰**；不新增状态词、不自动重跑、不改 `stratix_task_status` 口径。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
  依据：会话环境自报 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`，
  `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`（API 层未另做独立探测，
  未从响应体里回读模型标识 —— 如需以回读为准，请父会话复核时另取）。
- **返修轮数 = 0**（本 worker **未收到任何合同返修**；实现过程中的一次红灯是**自写测试**的自纠，
  已在下面「自纠记录」如实列出，不计入合同返修轮数）。
- **一次通过率：待父会话复核**（本 worker 不预写结论）。worker 侧事实：合同要求的 5 条验收命令
  本轮实跑**全绿**（真实输出见「验证」段），但最终判定归父会话。
- **写范围外改动文件数 = 0**。`git status` 实测（提交前）：
  ```
   M src/app/services/persistence/instance-loader-node.ts              （合同授权：3 个源码文件之一）
   M src/app/services/persistence/task-record-dao.ts                   （合同授权：3 个源码文件之一）
   M src/stratix-gateway/service/boot.ts                                （合同授权：3 个源码文件之一）
   M src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts （合同授权：既有测试文件）
  ?? src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts （合同授权：新测试文件）
  ?? reports/weak-model/task-255.md                                     （合同授权：本报告）
  ```
  （`git status` 里**没有**任何其它文件；`packages/task-engine/dist` 由 `typecheck` 脚本生成，属 gitignore，未进状态表。）
- 工作位置（本轮 worktree，**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**、
  未碰 `.long-run-agent`）：
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796579566099_19/worktree`，
  分支 `autopilot/task-255-orphan-queued`，基线 commit `0e991304`。
- 提交：本轮**一个** commit（message 含 `task_255`；哈希见 `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T18:00:27Z`
  （本机 `date`：`2026-12-07 02:00:27 CST`）。
- 纪律项：未改依赖 / 未改 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；
  未跑全量 Jest（父会话负责）。

## 根因（本单要修的洞）

- 真机现象：专用实例上 `stratix_task_list view=active` 长期返回 `task_198_live_a` /
  `task_198_live_b`（`status=queued`，角色 `char_task_198_live` 已不存在，副本 `wsp_live_a` /
  `wsp_live_b`），而 `stratix_task_status` 对同一 id 回 `task_not_found`
  —— 列表看得到、状态查不到 ⇒ 一条**永远排不完的幽灵任务**。
- 根因：启动对账 `reconcileOrphanedTasks`（task_243）**只收 running 行**；queued 行没人管。
  这些行的角色 / 副本都已不存在 ⇒ 永远不会有执行环来认领 ⇒ 永远停在 queued。

## 本轮改动（写范围）

| 文件 | 改动 |
|---|---|
| `src/app/services/persistence/task-record-dao.ts` | 新增 `loadQueuedTasks(db, options)`：与 `loadRunningTasks` **同构**（同一列清单、同一 `instanceScopeWhere`、同一 `toPersistedTaskRecord`），只换 `WHERE status = 'queued'` + `ORDER BY created_at, id` |
| `src/app/services/persistence/instance-loader-node.ts` | 新增**同步** `reconcileOrphanQueuedTasks(db, options)` + 两个原因常量 `ORPHAN_QUEUED_NO_CHARACTER_REASON` / `ORPHAN_QUEUED_NO_INSTANCE_REASON` + 结果类型 `OrphanQueuedReconcileResult`（含逐条 `reasons`） |
| `src/stratix-gateway/service/boot.ts` | 开机接线：调用点排在 `writeBackRestoredCharacters(...)` **之后**、`restoreWorldFromDatabase(...)` **之前**（同步，无 await）；注入 `characterExists`（`loadCharacters(options.db)` 的 id 集合 ∪ `service.store.getState().characters` 的 id）与 `instanceExists`（`instanceRegistry.get(...) != null`）；boot 返回值新增 `orphanQueuedReconcile`（同步结果，不是 Promise）；异常只记日志不挡 boot |
| `src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts`（新） | **7 条**用例（照 `task-orphan-reconcile.test.ts` 的真 sql.js 内存库夹具） |
| `src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` | **只新增 1 条**用例（既有 5 条用例**一个字都没改**）：开机前库里塞一条角色不存在的 queued 行 ⇒ boot 之后它是 failed、`orphanQueuedReconcile.reconciled === 1` |

### 对账口径（逐条落实）

1. **只认 `status = 'queued'`**：running / awaiting_approval / completed / failed / cancelled 一个不碰
   （由 `loadQueuedTasks` 的 WHERE 保证 + 用例 5 锁定）。
2. **角色不存在** ⇒ 落 `failed`：`output = ORPHAN_QUEUED_NO_CHARACTER_REASON + （角色 <id>）`，
   `endedAt = now()`（测试可注入），`startedAt` 保持原值（未派发 ⇒ 仍是 null，不伪造开工时间），
   `instance_id` **原样保留**（`upsertTask` 的 `COALESCE` 写侧 + 传原值 ⇒ 落库不改写归属）。
3. **角色存在、归属副本已不存在** ⇒ 落 `failed`：`output = ORPHAN_QUEUED_NO_INSTANCE_REASON + （副本 <id>）`。
   归属 id 按 `instance-scope.ts` 的步 N2 口径取 `task.instanceId ?? DEFAULT_INSTANCE_ID`；
   **默认沙盒（`wsp_sandbox`）恒视为存在**（旧行 `instance_id IS NULL` 与显式沙盒行都不会被误判），
   其它副本问 `options.instanceExists`，**没注入则视为存在**（保守：宁可漏作废，也不误杀还能派的任务）。
4. 写库用既有 `upsertTask`（与 running 对账同一写口）；函数开头同样 `ensureCharacterTasksTable(db)` 兜底建表。
5. **幂等**：只认 queued ⇒ 第二次调用 `reconciled = 0`，且**不改写已落的 endedAt**（用例 6 锁定）。
6. `reasons` 逐条给出（`'character_missing'` / `'instance_missing'`）；
   `logger` 打一行 `[orphan-queued-reconcile] N 条排队任务已落 failed（id=原因, …）`，**为 0 时不打**。

## 验证（真实 exit code / 计数，均为本机真实执行）

| 命令 | exit | 真实输出摘要 |
|---|---|---|
| `npx jest src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts --runInBand` | **0** | **3 suites passed / 16 tests passed**，0 failed，耗时 10.413 s（含本单新文件 7 条 + boot 文件新增 1 条 + 既有用例） |
| `npx jest src/stratix-gateway/service src/app/__tests__/persistence --runInBand` | **0** | **65 suites passed / 507 tests passed**，0 failed，耗时 20.989 s |
| `npm run typecheck` | **0** | `tsc --noEmit` 无诊断（前置 `build:task-engine` 成功，清单 fingerprint=968c7dd2…） |
| `npm run typecheck:app` | **0** | `tsc -p tsconfig.app.json --noEmit` 无诊断 |
| `npm run typecheck:tests` | **0** | `tsc -p tsconfig.test.json --noEmit` 无诊断 |
| `npx eslint --max-warnings 0 src/app/services/persistence/instance-loader-node.ts src/app/services/persistence/task-record-dao.ts src/stratix-gateway/service/boot.ts` | **0** | 无任何输出（0 warning / 0 error） |
| `git diff --check` | **0** | 无空白错误（exit 0，无输出） |

新用例的逐条断言摘要（新文件 7 条 + boot 文件 1 条，全部 PASS）：

| # | 用例 | 锁定的行为 |
|---|---|---|
| 1 | 角色不存在 ⇒ failed | `output` 含「角色已不存在」且等于 `ORPHAN_QUEUED_NO_CHARACTER_REASON（角色 char_task_198_live）`；`endedAt === 注入的 now`；`startedAt` 仍 null；`instance_id` 仍 `wsp_live_a`；`reasons[0].reason === 'character_missing'`；`logger` 恰好一行且含 `[orphan-queued-reconcile] 1 条排队任务已落 failed` |
| 2 | 角色存在 + 副本未登记 | `output` 含「所属副本已不存在」且等于 `ORPHAN_QUEUED_NO_INSTANCE_REASON（副本 wsp_live_b）`；`reasons[0].reason === 'instance_missing'`；归属仍 `wsp_live_b` |
| 3 | `instance_id` 为 NULL | 仍是 `queued`（`output` 空、`endedAt` null、`instanceId` 不带键）⇒ `reconciled === 0` |
| 4 | `instance_id = 'wsp_sandbox'`（显式） | 仍是 `queued` ⇒ `reconciled === 0`（默认沙盒恒视为存在） |
| 5 | 角色不存在但状态为 running / awaiting_approval / completed / failed / cancelled | 五行**一个不碰**（status / output / endedAt 全部原样）⇒ `reconciled === 0` |
| 6 | 幂等 | 第二次 `reconciled === 0`、`taskIds`/`reasons` 空；已落的 `endedAt` **不被改写** |
| 7 | 读口一致 | `listTaskPage(view='active')` 不再含两条幽灵 id、仍含健康行；`listTaskPage(view='failed')` 含它们且 `output` 分别是两条原因、`endedAt` = now |
| 8 | boot 接线（`default-sandbox-boot.test.ts` 新增） | boot 后该行 `status='failed'`、`output` 含「角色已不存在」、`endedAt` 有值、归属仍 `wsp_gone`；`booted.orphanQueuedReconcile.reconciled === 1`、`taskIds === ['task-198-live-a']`、`reasons[0].reason === 'character_missing'` |

## 自纠记录（如实列出，不计入合同返修轮数）

- **首次跑新用例时 2 条红灯**（`instance_id` 为 NULL / 显式 `wsp_sandbox` 两条用例被误判成孤儿，
  `reconciled` 期望 0 实得 1）：根因是**实现漏了「默认沙盒恒视为存在」这条特判** —— 代码注释写了
  但没落成分支，一律去问 `instanceExists`。
  修法：`owner === DEFAULT_INSTANCE_ID` 直接判存在，只有其它副本才问 `options.instanceExists`。
  改后复跑全绿（见上表）。**这不是合同返修**，是 worker 自写测试当场抓住的实现缺口。

## 未验证项（如实写明，不含糊）

- **真机端到端未做**：本 worker **没有**在自动驾驶专用实例上真实清掉 `task_198_live_a` / `task_198_live_b`
  （那需要父会话合并后重启专用服务）。本轮验证全部是
  **真件（真 SQLite + 真 boot 组合根）在进程内**的回归 —— 证明「开机对账这条通道会把这两种行落成
  failed、且健康排队任务一个不碰」，**不等于**真机上那两条幽灵任务已被清掉。
  真机清理由**父会话合并重启后**验证。
- **未起停真实服务 / 未发真实派单**：未跑过真实 driver 出队、真实 MCP 工具调用；
  `stratix_task_list` / `stratix_task_status` 的**口径一个字都没改**（本单只改库里的行状态），
  但「列表里不再出现幽灵行」这一条端到端效果**未在真机复验**。
- **未跑全量 Jest**（按合同禁止，父会话负责）；本轮只跑了合同指定的两个 jest 命令 + 三个 typecheck
  + 三个文件的 eslint。
- **`instanceExists` 的真机口径**：boot 里用的是 `instanceRegistry.get(id) != null`
  （照 boot 既有的 `instanceRegistry.get` 用法）。专用实例的注册表若不完整（某副本已删但注册表仍有残条），
  判据会偏保守（把仍登记的副本当存在）—— 这是合同指定的保守口径，未额外加严。

## 提交

一个 commit，message 含 `task_255`；哈希见 `git log --oneline -1`（本报告写入时为提交前状态，
提交后由 `git log` 实测）。

## 父会话复核（寻迹，2026-12-07）

- 结论：**一次通过 = 是**；返修轮数 0；越界 0；人工介入 0。
- 逐文件看 diff：3 个源码 + 新测试 + `default-sandbox-boot.test.ts`（只增 1 条用例）+ 本报告，全部在授权写范围内。开机顺序核对：
  `writeBackRestoredCharacters` → **本单 queued 对账** → `restoreWorldFromDatabase` → 既有 running 对账，与合同一致。
- 父会话实跑（集成分支 `autopilot/task-255-orphan-queued-final` = `origin/master 4dfa15b6` + `4086d43d`，无冲突）：
  - 合同 3 个测试文件 `--runInBand`：3 suites / 16 tests passed；
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：rc=0；eslint rc=0；`git diff --check` rc=0；
  - 全量 Jest（并行）：**482 suites passed / 1 skipped，7465 tests passed / 19 skipped / 0 failed**。
- 真机清掉 `task_198_live_a/b` 的证据：合并后重启自动驾驶专用实例时核实，见 PR 描述回填。
- 同族缺口（不在本单范围）：重启前合法的 queued 任务（角色与副本都在）重启后同样永不执行 —— 任务泵只订阅 `task.queued` 事件、世界态恢复不重放；已记 task_263，等 owner 拍板处置口径。
