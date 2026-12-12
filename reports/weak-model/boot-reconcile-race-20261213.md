# 开机对账竞态：②-b 与水合统一证据分流

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797103731102_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797103731102_1
```

## 真机证据（任务给定）

- 02:19 重启，提交 `4af67a7a`：journal 只有 `[orphan-reconcile] 转待续 1 条（task_1797099505993_10）`。副本水合的证据分流生效，任务转待续。
- 03:12 重启，提交 `0feb280c`：journal 为 `[service] 启动孤儿任务对账：1 条 running 任务已落 failed（task_1797102707612_1）`。②-b 先把带 `session_id` 且工作区完好的行落成 failed，绕过续接分流。
- 同一台机、同一提交线的两种结局说明：中断任务不能由两条路径的先后决定相位，必须共用证据分流与交接。

## 取舍与顺序论证

采用“保留②-b、与水合共用同一个 `reconcileOrphanedTasks` 和同一个 `onTaskRequeued`”方案，不删除②-b，也不搬动水合读路。

- `src/stratix-gateway/service/boot.ts:512` 创建一个 `createResumePumpHandoff`，在执行环装配后读取同一个 `service.taskService`；`:563` 注入副本水合数据源，`:997` 注入②-b。
- 两条路径因此使用同一证据判据：续接证据齐全则 `running → queued` 并交接既有任务泵；证据缺失则落 `failed`，保留 `restart_interrupted` 分类。
- `reconcileOrphanedTasks` 只读取 running 行。任一路径先完成分流，后一路径看到的都是 queued 或 failed，因而空转；两种先后顺序结论一致，不需要交换现有读路顺序。
- 未装配交接回调时，不再制造无人接走的 queued：证据齐全的行同样退化为 failed，并写 `[orphan-reconcile] 交接未装配，N 条退化为 failed（…）`，实现位于 `src/app/services/persistence/instance-loader-node.ts:509`、`:576`。

## task_not_found 核实（只记不改）

`task_1797102707612_1` 被②-b落为 failed 后已经是终态。`adoptResidualTask` 只收编 queued / running / awaiting_approval，终态在 `src/app/services/persistence/task-world-adoption.ts:107` 返回 `terminal`。MCP 的 `findTaskForRead` 只接受 `adopted` / `already_present`，其它结果折成 `undefined`（`src/stratix-gateway/mcp/tools/task.ts:874-881`），所以 `stratix_task_status` 最终抛 `task_not_found`（同文件 `:919-923`）。

结论：不是账本没有该行，而是“终态历史不收编”的既有边界没有覆盖这类被开机对账终态化的任务。本单未改收编口；修复留给 `mission_1796769774467_4` 家族。

## 测试清单

- `npx jest --silent --runInBand src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts src/app/__tests__/persistence/task-restart-resume.test.ts src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/app/__tests__/resume-pump-handoff.test.ts`：4 suites / 30 tests，全通过。
  - 真 boot + 真 SQLite + 假 transport：带 session 的 running 行转待续、被泵接走、续用同一 session 并完成（`boot-requeue-on-boot.test.ts:286`）。
  - 缺 session 的 running 行落 failed，`failureCode = restart_interrupted`，不进 transport（同文件 `:327`）。
  - 启动对账先行 / 副本水合先行两种顺序均为 queued、`restartResume` 保留且只交接一次（`task-restart-resume.test.ts:337`）。
  - 缺交接回调时退化为 failed，并钉住指定 journal 文案（同文件 `:170`）。
- `npm run typecheck`：通过，0 错。
- 第一次全量 `npx jest --silent`：退出 0；1 skipped + 688 passed（共 689 suites），19 skipped + 11338 passed（共 11357 tests），1 snapshot passed；154.736 s。
- 第二次全量 `npx jest --silent`：退出 0；1 skipped + 688 passed（共 689 suites），19 skipped + 11338 passed（共 11357 tests），1 snapshot passed；99.479 s。

## 留父会话

真机复验未在本单执行：由父会话重启续接探针，确认续接完成及 journal 顺序可复现。

未 push、未开 PR、未 merge。
