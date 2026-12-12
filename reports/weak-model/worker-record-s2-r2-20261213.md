# WorkerRecord 档案后评估 S2（R2）报告

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797109751738_38/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797109751738_38
```

## 范围与模块取舍

本单只实现任务终态后的 WorkerRecord 样本追加、该角色 record 重算、`<dataDir>/worker-records.json` 原子落盘与 stale 定时标记。S1 的 `computeWorkerRecord`、`classifyTaskKind`、判据和阈值未修改。

模块按现有 `-node` 持久化命名拆开：

- `src/app/services/worker-record-store-node.ts`：Node 文件读写、version 1 形状校验、50 条样本上限、20 条聚合调用、stale 落盘。
- `src/app/services/worker-record-service.ts`：纯样本映射、终态事件订阅、fire-and-forget 串行编排、60 秒定时器。
- `src/stratix-gateway/service/stratix-service.ts:790-804`：仿 progression 在组合根创建 WorkerRecord 服务；`:918` 启动订阅和定时器，`:925` 停机清理。
- `src/stratix-gateway/service/boot.ts:600`、`:631-639`：数据库和 dataDir 同时存在时接生产结果读口；`:864-873` 等 copilot / jointDebug / evalLoops 装配后再构造 `TaskResultService`，避免终态读取丢掉评估或交付证据。

没有改 `task-service.ts` 的收尾路径。事件订阅覆盖 completed / failed / cancelled 的统一相位事实，旁路异常不进入收尾调用栈；completed 全文在当前调用栈落库后，Promise 队列才异步读结果信封。没有新增 WorldState 字段或广播，也没有改 registry / `mission_ready`。

## cherry-pick 与新版接线

以 `e332aeee` 为基线执行 `git cherry-pick 2582b9e0`，生成接续提交 `bd76cfbf`。没有冲突，不需要手工冲突修复；逐文件结果如下：

- `src/app/services/worker-record-service.ts`、`worker-record-store-node.ts`、`src/app/__tests__/worker-record-service.test.ts`：作为新文件直接接入。
- `src/stratix-gateway/service/boot.ts`：干净应用；结果读口仍在新版开机对账统一分流结构中，孤儿对账逻辑未改。
- `src/stratix-gateway/service/stratix-service.ts`：Git 自动合并；WorkerRecord 构造仍在 progression 之后、执行环启动仍在既有位置，stop 顺序保留新版权限上限与执行环接线，未覆盖其改动。
- 上轮报告 `worker-record-s2-20261213.md` 不沿用为本单交付，改以本 R2 报告记录当前工作区、基线与验收结果。

## 样本逐字段映射

映射入口为 `src/app/services/worker-record-service.ts:59`。

| 字段 | 来源与缺省口径 |
| --- | --- |
| `taskId` | 终态事件任务行 `task.id`。 |
| `status` | 结果信封 `status` 优先；信封缺席取任务行 `status`。 |
| `failureCode` | 结果信封 `failureCode` 优先；信封缺席用既有 `taskFailureCode(task)`。 |
| `firstAttemptPassed` | 仅 `completed` 且返修轮数为 0、无写范围 violation、G2 不是 failed 时为 true。即 G2 passed + 零 violation 且无返修证据算一次过；G2 缺席但没有反证也按一次过，不擅自判失败。 |
| `reworkRounds` | `evaluation.currentAttempt - 1` 优先，其次 `spec.version - 1`；两者都无证历史固定 0。`pipeline.attempts` 是认领/执行次数，不冒充返修。 |
| `outOfScope` | `writeScope.violations.length > 0`；无 violations 即 false。 |
| `timedOut` | 最终采用的 `failureCode === 'timeout'`。 |
| `durationMs` | `endedAt - startedAt`，负数钳为 0；`startedAt` 缺失固定 0，不拿 createdAt 猜执行起点。 |
| `kind` | 找到 `task.missionId` 对应编组任务时，调用 `classifyTaskKind(mission.title, task.labels 展开数组)`；标签先于标题。查不到编组任务一律 `other`，不拿子任务标题猜类别。 |
| `model` | 结果信封扩展字段 `agentKind` → 任务行扩展字段 `agentKind` → 角色绑定 `agentKind`；三者都没有固定 `unknown`。不使用 driver 或角色的具体模型名冒充 agentKind。 |
| `endedAt` | 结果信封 `endedAt` → 任务行 `endedAt` → 本次终态观察时刻，统一转 ISO 字符串。 |

## 原子写、损坏降级与并发口径

- 文件形状为 `{ version: 1, characters: { [characterId]: { samples, record } } }`，写入实现位于 `worker-record-store-node.ts:113-122`，追加与 stale 落盘位于 `:162-197`。
- 每次写入先建 dataDir，再写同目录 `.<pid>.<random>.tmp`，随后 `rename` 覆盖正式文件；finally 清理可能残留的临时文件。测试实际 spy 到临时文件与 rename，并确认目录无临时文件残留。
- 追加后按 `endedAt` 排序保留最近 50 条，再调用 S1 聚合；S1 自己按 `endedAt` 取最近 20 条。
- append 与 stale 共用实例内 Promise 串行队列，每次 mutation 重读最新文件，避免本实例的定时器与终态事件互相覆盖。跨进程没有文件锁，不支持多 writer；生产只在单个 service 组合根创建一个实例，`stratix-service.ts:791` 的注释钉住此前提。
- 文件不存在返回空 version 1；坏 JSON、形状非法或读取失败均整份降级为空，不半恢复。每个 Store 实例只告警一次，随后新样本可从空状态重新落盘。

## stale 常量与生命周期

- `WORKER_RECORD_STALE_INTERVAL_MS = 60_000`（`worker-record-service.ts:12`）：SPEC 指定的一分钟检查节拍。
- `WORKER_RECORD_SAMPLE_CAP = 50`（`worker-record-store-node.ts:17`）：原始样本保留上限，给后续聚合窗口调整留余量；当前聚合仍为 S1 的 20。
- `WORKER_RECORD_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000`（`worker-record-store-node.ts:19`）：SPEC 指定的一周无新终态即陈旧，避免长期不活跃 worker 沿用旧能力档。
- stale 检查看 50 条原始样本中的最新 `endedAt`，不是只看 20 条聚合窗口；无样本或 `now - latestEndedAt > 7 天` 时标 true。恰好等于阈值不标。未超阈值不重写文件，新样本追加会重新得到 `stale: false`。
- 定时器在 `worker-record-service.ts:120` 创建并 `unref()`；stop 同时 clearInterval 和退订总线。stale 抛错与终态重算抛错一样只进日志。

## 用例钉住的实现点

新增 `src/app/__tests__/worker-record-service.test.ts`，9 条全过。

| 用例 | 钉住的实现点 |
| --- | --- |
| `:172` 终态事件 | 总线事件 → 样本追加 → record 重算 → version 1 原子落盘；窗口、持续时间、分类与 model 同时可读。 |
| `:222` 逐字段映射 | timeout、violation、G2 failed、返修轮数的反证；信封 agentKind 优先；无编组任务归 other。 |
| `:292` 第 51 条 | 按 endedAt 删除最老样本，仅保留最近 50 条。 |
| `:308` 20 条聚合 | Store 虽保存更多原始样本，record 仍只用最近 20 条，旧失败/越界/超时不泄漏。 |
| `:336` 损坏 JSON | 整份从空状态重建且同一实例只告警一次。 |
| `:354` 超阈值 stale | 超过 7 天标 true、更新 updatedAt 并落盘。 |
| `:367` 未超阈值 stale | 保持 false，文件逐字不变。 |
| `:382` 定时器生命周期 | 60 秒只调 stale 检查，stop 后继续推进时间也不再触发。 |
| `:408` 重算抛错 | append 拒绝时终态事件仍同步到达后续订阅者，flush 不 reject，只留下明确日志。 |

既有 `progression-service.test.ts` 与 `worker-record.test.ts` 未改判据，34 条回归全过。

## 验收命令与退出码

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run typecheck` | 0 | task-engine 构建与生产 TypeScript 检查通过。 |
| `npx jest src/app/__tests__/progression-service.test.ts src/app/__tests__/worker-record.test.ts --silent` | 0 | 2 suites / 34 tests 全过。 |
| `npx jest src/app/__tests__/worker-record-service.test.ts --silent --runInBand` | 0 | 1 suite / 9 tests 全过。 |
| `npx jest --silent` | 0 | 693 suites / 11401 tests 通过，1 suite / 19 tests 跳过，1 snapshot 通过；总耗时 156.547s。 |
| `git diff --check` | 0 | 干净。另以 `git diff --check e332aeee` 核对基线差异，退出码同为 0；写范围仅五个实现/测试文件及本 R2 报告。 |

## 未做事项

S3 的 registry / `mission_ready` WorkerRecord 出口未做；S4 的经验按结果加权与 `exp_events.task_id` 未做。本单没有 token/usage 成本统计，也没有把 WorkerRecord 放进 WorldState 或任何广播快照。
