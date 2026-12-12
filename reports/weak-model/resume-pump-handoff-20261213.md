```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797101458589_7/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797101458589_7
```

# 转待续交接泵 R2：对账转 queued 后必须有人接

## 交付状态

捡回 `e1dd3114` 的方案①草稿，完成并验证 app 侧对账回调、续接标记水合、定向泵入口与启动前排队；同时修复本轮 app 门禁暴露的三套测试环境兼容问题。**生产修复尚未闭环**：唯一开机组合根在 `src/stratix-gateway/service/boot.ts`，本任务合同明确禁止修改 `src/stratix-gateway`，因此不能在本工作区接上生产回调。下文列出父会话所需的接线；当前改动不冒充真机已修复。

## 根因时序

```text
SQLite running 行          boot / 对账                 task-service / 泵
       │                       │                              │
       │                       │ createStratixService          │
       │                       │（执行环已构造，尚未 start）     │
       │                       │                              │
       │                       │                         start()
       │                       │                     requeueOnBoot()
       │                       │                              │ 扫 WorldState.tasks
       │                       │                              │ 大厅态无任务 ⇒ 0 条
       │                       │                              │ 同拍无「开机重新入队」
       │ 02:19:10              │ reconcileOrphanedTasks       │
       ├──────────────────────>│ running → queued             │
       │ restartResume 落库     │ 只写库 / 投影                 │ 无 task.queued
       │                       │ 无 onTaskRequeued             │ 内存队列仍为空
       │                       │                              │
       │ 此后 13+ 分钟          │                              │ 无执行环认领
```

真机板上证据：`02:19:10 [orphan-reconcile] 转待续 1 条（task_1797099505993_10）`；同拍没有 `[task-service] 开机重新入队`。这说明 `requeueOnBoot` 先于对账执行，而且对账只落 queued，没有把该行交给内存 FIFO。进入副本后的 `project.changed → requeueOnBoot` 能覆盖后续水合路径，但覆盖不了一直停在大厅态的开机路径。

## 方案取舍

- **采用①注入件交接**：`reconcileOrphanedTasks` 新增 `onTaskRequeued(record)`，每转待续一行调用一次；同步抛错与异步拒绝都只记日志，不改变对账结果，也不阻断后续行。
- `createResumePumpHandoff` 从刚落库的 `task_meta.restartResume` 构造 `CharacterTask`，调用 `taskService.requeueTask`，确保续接轮拿到原 sessionId，而不是退化成新会话。
- `requeueTask` 与 `requeueOnBoot` 共用 `requeueTasks`：同一套相位过滤、排序、去重与 `enqueue → pump`。大厅态缺这一条任务时只定向收编该行；`start()` 前只排队，`start()` 订阅事件后才出队。
- **不采用②顺序兜底**：单纯提前对账仍依赖启动时全量世界态包含任务，不能表达“这一行刚转 queued，现在交给泵”；还会扩大启动水合语义。①可以直接修复缺口，无需改变全局启动顺序。
- 续接租约仍走既有 `restoreTaskWorkspaceLease`；恢复失败仍诚实 failed，不 prepare 新工作区。

## 改动清单

- `src/app/services/persistence/instance-loader-node.ts`：对账回调、异常隔离、loader 透传；导出带续接标记的行转换。
- `src/app/services/task-service.ts`：新增 `requeueTask`；与开机全量交还共用入队路径；支持 start 前接收交接、start 后泵出。
- `src/app/services/resume-pump-handoff.ts`：app 侧组合根适配器，连接落库行、续接标记与任务泵。
- `src/app/__tests__/persistence/task-restart-resume.test.ts`：逐行交接、标记水合、同步/异步异常自吞。
- `src/app/__tests__/resume-pump-handoff.test.ts`：真实 SQLite + 真 store/task manager + 脚本 transport 的端到端 app 集成验证。
- 三红套件只做测试环境修正：`sandbox-ro` 隔离宿主注入的提示变量；`sandbox-whitelist` 在外层只读沙箱中把“非 /tmp 的对照目录”落到可写工作区；`delivery-gate-service` 的进程组杀树用例直跑 bash，使日志 PID 与测试进程处于同一 namespace。既有沙箱、EROFS 与真实杀树断言均保留。

## 测试清单

- `npm run typecheck`：0 错。
- 交接定向 3 套件：24/24 条通过。
  - 对账转 queued 后回调一次，回调可读 restartResume。
  - 同步抛错、异步拒绝均不影响两行落 queued。
  - 对账交接发生在 start 前时零 spawn；start 后泵出续接任务。
  - 续接 spawn `sessionId === 'session-resume'`；普通 queued 任务 `sessionId === null`。
  - 既有 `requeueOnBoot` 幂等、FIFO、普通任务与续接任务、租约恢复成功/失败用例全绿。
  - 既有对账幂等、failed 分流、工作区证据判定全绿。
- 三红定向复验：3 套件、46/46 条通过。
- `npx jest src/app --silent`：218/218 套件、2916/2916 条通过，0 snapshot 失败。
- 全量 `npx jest --silent`：688 套件通过、1 跳过，11330 条通过、19 跳过、0 失败；snapshot 1/1 通过。

## 父会话必须完成的生产接线

在 `src/stratix-gateway/service/boot.ts` 的开机 `reconcileOrphanedTasks(options.db, { ... })` 中加入（并导入适配器）：

```ts
onTaskRequeued: createResumePumpHandoff({
  db: options.db,
  getTaskService: () => service.taskService,
}),
```

该位置握着同一个 `service.taskService`。开机对账发生时执行环已经 start，定向交接会立即出队；`requeueTask` 同时覆盖其它装配顺序下 start 前先排队的时序。副本 `read()` 后的既有 `project.changed → requeueOnBoot` 路径保持不动。

待父会话重启续接探针。
