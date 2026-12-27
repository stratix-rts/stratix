# 开机对账补「重新入队」这一档 · 执行报告（task_1796767995938_7 · OpenClaw 通道 · 砌墨）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796767995938_7/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-queued-requeue-on-boot
```

**结论一句话**：合同 A / B / C 落地，一个 commit；五条验收在终态代码上按派单顺序真实跑完全绿（三段 typecheck 退出码 0、带过滤的 Jest 31 套 / 365 条、architecture 5 套 / 31 条、全量 Jest 537 套通过 / 8745 条通过、`git diff --check` 无输出）；变异抽检 8 处全部杀死、逐字节还原。**与合同字面不一致、需要父会话过目的在第二节**，最重要的一条：合同 B 的接线点（`taskService.start()` 之后调一次）在 service 拓扑的**真实重启路径上扫不到任何任务**——开机是大厅态，库里的 queued 行要到 `project.enter` 才进 store。我按 owner 原话「服务启动 / **世界态恢复后**」补了第二个触发点（进副本装载完成后再交还一次），服务级用例因此比合同多一步 `project.enter`。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker，角色：游戏开发 / 像素美术——本单是工程单，按合同的工程口径施工） |
| 模型标识 | `newapi/glm-5.4`（运行时上下文的 Current model identity） |
| 运行时 | 每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`（未用 `mise exec --`）：`node -v` = **v23.11.1**，`npm -v` = **10.9.2**（仓库钉子 `.mise.toml` / `.nvmrc` = 23.11.1，`engines` `>=23.11.0 <24`） |
| worktree / 分支 | 上方 `pwd` 输出 / `autopilot/mission-queued-requeue-on-boot`（`git -C /home/hotjp/Work/stratix worktree list` 核对过，路径与分支名后缀相符） |
| 基线 | 开工时 `HEAD` = `origin/master` = `eb9745c6`（分支就是 master 的头，无漂移）。派单点名的证据提交 `0e991304` 更早：`0e991304..HEAD` 的提交改过写范围内的文件，但派单给的行号与开工时源码逐条对上（`case 'task.queued'` :2620、`start()` :1709、`enqueue` :2755、`stratix-service.ts` :635、`boot.ts` :812）——下面引用的是**改后**行号 |
| 任务号真源 | 派单信封「任务号：task_1796767995938_7」；主会话当天日记 `memory/2026-12-09.md` 里 `grep -c -F` 命中 1 条 |
| 耗时 | 以 Stratix 时间戳为准（派单信封 `[Wed 2026-12-09 06:13 GMT+8]` → 本提交的 committer date）；本报告不自报起止 |
| 越界改动 | **0 个**。`git status --short` 只有写范围内的 3 个源码 + 2 个新测试 + 本报告；`src/app/services/persistence`、`packages/task-engine`、`package.json`、lockfile、`src/core`、`src/app/main` 的 diff 为空 |
| 既有断言改动 | **0 条**。`task-service.test.ts`、`task-orphan-queued-reconcile.test.ts`、`default-sandbox-boot.test.ts` 都没动 |
| 施工中的 Stratix WIP 提交 | 没有（提交前 `git log --oneline -1` 仍是 `eb9745c6`） |
| 轮数 | 首轮；一次通过率待父会话复核 |

## 二、偏差与需要父会话裁决的地方（先看这一节）

### 偏差 1（重要）：合同 B 的接线点在真实重启路径上是空转，我补了第二个触发点

**合同原条款**：B. `stratix-service.ts` 在 `taskService.start()` 之后紧接着调用 `taskService.requeueOnBoot()`；3.2 的服务级用例「库里种 queued 行 ⇒ boot 之后在档的那条被执行」。

**源码事实**（全部只读核对）：

- service 开机是**大厅态**，任务不进内存态：`boot.ts:855-856` 的 `restoreWorldFromDatabase` 只恢复角色与单位（`world-restore.ts:77-78` 只写 `characters` / `units`），快照也不带任务（`world-persist.ts` 里 `grep -c tasks` = 0）。既有用例早就钉着这件事：`default-sandbox-boot.test.ts:411-412`「任务不进内存态（进副本才读库）」「`expect(store.getState().tasks).toEqual([])`」。
- 库里的 queued 行要到 `project.enter` 的装载才进 store：`instance-loader.ts:242` `store.replaceEntities(snapshot)`，任务按角色从库里读（`instance-loader-node.ts:522-524`）。装载**不发** `task.queued` ⇒ 没有执行环认领。
- 实证：只实现 A、不接线时，服务级用例在 `project.enter` 之后等了 10 秒超时——任务进了 store、停在 queued、假 transport 一次都没被调（`/tmp/qrb_2_a_only.log`，4 条红）。也就是说在 service 拓扑里，**永久 queued 的真实触发点是进副本装载，不是开机**。

**做法**：合同 B 那一行照做（`stratix-service.ts:658`）；另外在同一个组合根里订阅 `project.changed`，进入副本（`instanceId` 非 null）时再调一次 `requeueOnBoot()`（`stratix-service.ts:649-655`）。`project.changed` 是 core 在「装载完成 + 写完 activeInstanceId」之后广播的权威信号（`core/runtime.ts:457`、`:490`）。方法幂等，所以两个触发点可以并存；退出副本（`instanceId = null`）不触发。

**理由**：owner 拍板原话是「服务启动 / **世界态恢复后**，把仍为 queued 的任务重新交给任务泵」；标题目标是把合法 queued 任务重新交给任务泵。只做合同字面那一行，这单交付的方法在生产 service 路径上永远返回空数组。

**怎么裁决**：如果只要合同字面，删掉 `stratix-service.ts:649-655` 那段订阅与 `:651` 的调用即可（stop 合并 `:653-656` 改回 `stopTaskExecution = stopExecutionLoop`），但那样 3.2 描述的现象在 service 拓扑下依旧存在。

**行为变化的副作用面**（同一机制带来的、合同没点名的变化，如实列出）：同进程内角色忙时排队的任务，切走副本会让 `unload` 清空 `store.tasks`，角色空出来后 `pump` 的 `isStillQueued` 判它已不在队列而丢弃；现在切回副本时它会被重新交还。这与 owner 的口径一致，但我没有单独写用例钉这条（见第六节）。

### 偏差 2：合同 3.2 的 `booted.service.start()`

`StratixService` 没有 `start()`，只有 `stop()`。合同 B 的原话是「在 `taskService.start()` 之后」，按此理解为「`createStratixService` 里执行环订阅之后」，即 boot 返回时已经交还过一次。

### 偏差 3：服务级用例多一步 `project.enter`，夹具抄了三处

合同 3.2 的三条断言（在档的那条被执行恰好一次、不在档的被 task_255 落 failed 且没被执行、`orphanQueuedReconcile.reconciled === 1`）一条没少，只是执行发生在 `project.enter` 之后。夹具：`default-sandbox-boot.test.ts` 的「孤儿排队任务对账（task_255）」组（快照 / 注册表 / `bootStratixService`）、`character-survives-entity-replace.test.ts`（`createServiceStorage` + `getDatabase()` 单例库 + `storage` 进 boot）、`boot.test.ts` 的 `createTransport` 用例（假 transport 注入口）。该目录已有的「开机 + 假 transport」夹具是 `boot.test.ts` 与 `task-execution.test.ts` 里的 `makeFactory` / `createTransport` 写法，我照它们写的。

**为什么接真 storage**：第一版夹具没接 `storage`，「切走再切回」那条用例红了——任务执行完没落库，库行还是 queued，第二次装载又执行了一遍（假 transport 被调 2 次）。生产入口 `src/stratix-gateway/index.ts:268`、`:292` 是接了 `createServiceStorage` 的，所以改成真 storage（与生产同口径）后用例转绿，并顺带断言了库行 `queued → completed`。这也暴露出一条已知限制，见第六节。

### 偏差 4：用例比合同列的多

单元（合同 ①–⑤ 之外）：同刻按 id 字典序、②-b（已在内存队列里排队的不重复入）、④-b（id 超过 20 个只列前 20 个）。服务级（合同 3.2 之外）：切走再切回不重复执行、退出副本不触发、组合根接线（轻量夹具，钉合同 B 那一行——变异 M2 靠它杀）。多出来的都是合同 A / B 里写了但没有对应用例的分支。

### 偏差 5：流程

- 读技能（`skills_read stratix-worker-dispatch`）的调用与开工检查命令（`pwd` / `git rev-parse` / `node -v`）同批并行，命令自带 `cd` 到正确的 worktree，结果有效；技能读完之后才跑后续命令。
- 开工第一条命令不是 `git -C <主检出> worktree list`，第二条补做。

## 三、改动文件清单（行号取自 `grep -n`）

| 文件 | 改动 |
|---|---|
| `src/app/services/task-service.ts` | `:1697` 常量 `REQUEUE_ON_BOOT_LOG_MAX_IDS = 20`；`:1746` 接口 `requeueOnBoot(): { readonly requeuedTaskIds: readonly string[] }`（JSDoc 写明口径与「Electron 拓扑本单未接」）；`:2886` 实现；`:3609` 挂到返回对象。`+72 −0` |
| `src/stratix-gateway/service/stratix-service.ts` | `:635` `const stopExecutionLoop = taskService.start();`；`:637` 非空别名；`:649-655` `project.changed` 订阅；`:658` 合同 B 的 `taskService.requeueOnBoot();`。`+24 −1`（那 1 行删除是 `:635` 把原来的 `stopTaskExecution = taskService.start();` 拆成两句） |
| `src/stratix-gateway/service/boot.ts` | 仅注释：`:823-825` 在「②-b-2」块里补分工说明（这里对账只管作废，合法排队由 `requeueOnBoot()` 交还） |
| `src/app/__tests__/task-service-boot-requeue.test.ts` | 新文件，8 条 |
| `src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts` | 新文件，4 条 |
| `reports/weak-model/mission_queued_requeue_on_boot.md` | 本报告 |

实现要点（`task-service.ts:2886-2912`）：`tasks` 缺省返回空数组（`:2888`）→ 只取 `status === 'queued'` → 跳过评估前缀（`:2891`，与 `:2657` 的 `case 'task.queued'` 同一例外）→ `createdAt` 升序、同刻 id 字典序（`:2893`）→ 逐条走既有 `enqueue`，内存队列里已有同一 id 的跳过（`:2898`）→ 有交还才打一行日志（`:2905`）。不改相位、不落库、不新增依赖、不碰 `@stratix-rts/task-engine`、不改 `reconcileOrphanQueuedTasks` 的裁决。

## 四、新增用例清单

`src/app/__tests__/task-service-boot-requeue.test.ts`（假 transport + 真 store / 真 task manager；「重启」的模拟 = 任务先落进 store、执行环再 `start()`）：

1. ① 只交还 queued（评估前缀除外），createdAt 早的在前；running / completed / failed / 评估单一个不碰（两条分属两个角色，经 `startTask` 进 running；另四条相位不变、transport 没收到）
2. 同刻（createdAt 相同）按 id 字典序交还
3. ② 幂等：再调一次返回空数组，transport 调用次数不变
4. ②-b 已在本进程内存队列里排队的（角色忙、store 里仍是 queued）不重复入，放行后只执行一次
5. ③ tasks 缺省 ⇒ 返回空数组、不抛
6. ④ 日志：恰一行、含条数与两个 id、不含提示词；0 条时没有这一行
7. ④-b id 超过 20 个：只列前 20 个再加「等 N 条」
8. ⑤ 同一角色两条 queued：并发仍为 1（第二条等第一条收尾才进 transport）

`src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts`（真 SQLite + 真 storage + 真快照 + 真 `bootStratixService` + 假 transport）：

9. 角色在档的 queued 行在进副本装载后被执行一次（库行 queued → completed）；角色不在档的被 task_255 落 failed 且没被执行；`reconciled === 1`；开机那一拍交还 0 条；经 service logger 出来的恰好一行审计
10. 切走再切回不会重复执行
11. 退出副本（`project.changed(null)`）不触发交还（spy 钉：进入 +1、退出不加）
12. 组合根接线：传入的 store 已含 queued 任务 ⇒ `taskService.start()` 之后立刻交还，只执行一次

## 五、验证

### 变异抽检（写报告之前做；脚本 `/tmp/qrb_mutate.py`：精确字符串替换、恰好命中 1 处才算改上 → 跑对应用例 → 还原 → 逐字节比对）

| # | 改坏的地方 | 对应用例 | 结果 |
|---|---|---|---|
| M1 | 去掉 A 的「跳过评估前缀」那一行（`task-service.ts:2891`，合同指定；兼作脚本校准） | ① | **杀死**，1 红 |
| M2 | 去掉 B 的接线那一行（`stratix-service.ts:658`，合同指定） | 用例 12 | **杀死**，1 红（等 10 秒超时：没人交还） |
| M3 | 去掉进副本装载后的交还（`stratix-service.ts:651`） | 用例 9 / 10 / 11 | **杀死**，3 红 |
| M4 | 去掉幂等去重（`:2898`） | ②-b | **杀死**，1 红 |
| M5 | `tasks` 缺省的守卫给错值（`:2888`） | ③ | **杀死**，1 红 |
| M6 | 0 条也打日志（`length > 0` → `>= 0`） | ④ | **杀死**，1 红 |
| M7 | `createdAt` 排序反转 | ① | **杀死**，1 红 |
| M8 | 同刻 id 字典序反转 | 同刻用例（另带 3 条同角色用例） | **杀死**，4 红 |

合计 **8 / 8 杀死**，无存活、无「没改上」；8 处还原后都与原文逐字节一致，工作区状态与开跑前一致。合同点名的两处是 M1、M2。原始输出：`/tmp/qrb_13_mutations.log`。

### 验收命令（最后一次代码改动之后、变异还原之后，按派单顺序，06:27:30–06:29:03 跑的这一轮）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | `error TS` 0 处 |
| 2 | `npx jest src/app/__tests__/task-service src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts src/stratix-gateway/service/__tests__ --runInBand` | 0 | `Test Suites: 31 passed, 31 total`、`Tests: 365 passed, 365 total` |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`、`Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4`（跑前 `nproc` = 20，未与别的重命令并行） | 0 | `Test Suites: 1 skipped, 537 passed, 537 of 538 total`、`Tests: 19 skipped, 8745 passed, 8764 total` |
| 5 | `git diff --check` | 0 | 无输出（报告文件写入后再跑一次 `git diff --cached --check`，见提交链） |

- **基线**（动手前）：第 1 条三段退出码全 0；第 2 条 `29 passed` / `353 passed`。
- **增量对账**：`--listTests` 基线 29 个文件，落盘后 31 个，多出的两个正是两个新测试文件；`Tests:` 从 353 到 365，**恰好等于新增的 12 条**，没有新文件没被跑到，也没有既有用例被吃掉。
- **全量 Jest 的 skipped**：带 `○ skipped` 的套件都在 `tests/agent-platform/workflow/WorkflowStore.test.ts`、`tests/asset-pipeline/lpc-assets-pipeline.test.ts`、`tests/stratix-agent/SkillExecutors.test.ts`、`tests/stratix-orchestration/AgentMessageRouter.test.ts`，与改动文件无关。基线上我没有跑全量（派单只要求至少第 1、2 条），所以没有基线的全量数字可逐字对比。
- ESLint（合同没列，自检）：三个源码文件 0 error；两个测试文件被仓库的 ignore 规则跳过。
- **施工中红过的地方**：① 实现前先落断言，两个新文件编译红（`Property 'requeueOnBoot' does not exist`，预期）；② 只实现 A 不接线，服务级 4 条红（预期，同时是第二节偏差 1 的实证）；③ 接线后 `stratix-service.ts` 一处 `TS18047`（回调里 `taskService` 是外层可空变量）——加非空别名修掉；④ 测试文件 import 放错组（`PersistedTaskRecord` 属于 `task-record-dao`）——改 import；⑤ 服务级夹具没接 storage 导致「切走再切回」红——改成真 storage（偏差 3）。产品逻辑没有为了过测试改过。

### 一段真实输出（用例①的同一组输入；由一次性探针打印，探针文件跑完即删、未进仓库）

```
PROBE_IDS {"early":"task_013","late":"task_011","evaluation":"task_009","running":"task_001","completed":"task_003","failed":"task_006"}
PROBE_RESULT {"requeuedTaskIds":["task_013","task_011"]}
PROBE_LOG ["[task-service] 开机重新入队 2 条排队任务：task_013, task_011"]
PROBE_STATUS {"early":"completed","late":"completed","evaluation":"queued","running":"running","completed":"completed","failed":"failed"}
PROBE_CALLS 2
```

（`task_011` 是晚排队的那条、先派发；`task_013` 是早排队的那条、最后派发——返回次序跟 `createdAt` 走。日志里只有任务 id。）

## 六、已知限制与未验证项

1. **Electron 拓扑没接**（合同明示）：`src/app/main/main-entry.ts:2399` 的 `taskService.start()` 之后没有交还，渲染侧留在 store 里的 queued 任务仍停在 queued。
2. **未接 storage 的宿主会重复执行**：`requeueOnBoot` 以「store / 库里仍是 queued」为唯一依据。任务执行结果没落库时（没接 `storage` 的嵌入式用法），切走再切回会再跑一遍。生产入口接了 storage（`gateway/index.ts:268`、`:292`）不受影响；要不要在方法里再加一道「本进程已出队过的 id 不再入」的防线，合同没规定，我没加——加了会让「守门不过 → 装好 agent → 切回复重试」这条路也被堵死，需要父会话 / owner 拍板。
3. **治理文档 §9 第 6 条的「显式状态与呈现」没有落地**：文档写的是对齐 LRA `needs_recovery` 的显式状态；本单按合同硬性要求不新增状态词、不改状态机，审计由返回值 `requeuedTaskIds` + 一行日志承载。文档在 `/home/hotjp/Work/stratix-docs/docs/MISSION-GOVERNANCE.md`（本地分支 `docs/product-atlas`），只读过第 3、6 条：卡死恢复走唯一受控通道、不放宽状态机、启动即对账——本单走的正是这一条通道。
4. **没单独写用例的行为**：切走副本导致排队任务被 `pump` 丢弃、切回后被重新交还（偏差 1 末尾那条）；进副本时库里的评估任务被跳过（方法层由用例 ① 钉住，服务级没单独钉）。
5. **真机没验**：只在单测里用真 SQLite + 真 boot 验过，没有在专用实例上重启实测（合同不许碰运行中的实例）。
6. 全量 Jest 的 skipped 套件 / 用例我没逐个核对基线归属，只确认了它们都不在改动涉及的目录下。

## 七、对 LRA `recover_task_list` 的一句对照

读了 `lra/task_manager.py:1312`（定义）与 `:1397-1442`（恢复循环）：它扫 `tasks/` 目录重建任务列表，已在列表里的 id 直接跳过（幂等），逐条恢复成 `pending` 而不是假装完成，异常逐条写进返回值（`任务id: 原因`），最后交出 `recovered_count` / `recovered_tasks`。本单对齐的是这三点——幂等跳过已知、恢复到待执行相位、交还了几条与哪几条可审计（`requeuedTaskIds` + 一行日志）；差别是 LRA 把失败原因也带进返回值，本单守门不过的任务走既有 `pump` 路径直达 failed 带原因，不进返回值。
