# 工作区保留策略与 GC 验收报告

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797103878397_6/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797103878397_6
```

## 实现口径

- `gcTaskWorkspaces` 位于 `src/app/services/task-workspace-lifecycle-node.ts`，是显式调用口，本单未接自动周期。
- 只处理登记条目对应任务已确证为 `completed / failed / cancelled`、无活跃租约且目录仍在的工作区。任务不存在、相位读取失败、`running / queued / awaiting_approval`、登记态 `active` 或执行环在途租约均跳过。
- 删除顺序按登记 `createdAt` 升序；时间无效时退回目录 `mtime`，同刻按任务 id 稳定排序。超期项无论容量是否超标都回收；随后仅当总量仍超上限，才继续回收未超期项。
- 每删一个目录即把对应登记迁成 `reclaimed`，沿用同目录临时文件加 `rename` 的原子写法。条目、分支和 `execution` 现场均保留。
- 删除目标必须是 `<dataDir>/task-workspaces/<taskId>/worktree` 或既有 `worktree-r<N>` 归档形状；登记损坏不能把删除引到根外。
- 单目录删除失败不中断后续目录。返回值含 `deleted / skipped`、逐项原因、起止字节数与释放字节数；日志同样逐项列出删除和跳过原因。
- 容量与释放量按登记在案的 `worktree` 目录递归求和，`lstat` 不穿透软链接；`maxTotalGb` 按 GiB（1024³ bytes）换算。
- `reclaimed` 是分支探针和创建路径的唯一既有分支复用例外：目录已删时，新派单先清理陈旧 worktree 元数据，再接回保留分支的 HEAD；`active / retained / recycled` 仍拒绝复用。

## 配置与缺省值依据

配置文件为 `<dataDir>/workspace-gc.json`：

```json
{
  "retainDays": 7,
  "maxTotalGb": 50
}
```

- `retainDays = 7`：采用父会话拍板值。相对当前 5 天即积累 552 个目录的读数，7 天给审批、验尸与短期返修留出一周窗口，同时避免已完成工作区无限积累。年龄锚点是 `createdAt`，无效时才用目录 `mtime`，不把推测的收尾时间当成事实。
- `maxTotalGb = 50`：采用父会话拍板值。低于当前真机 82G，可在超期清理之后仍超标时提供明确的硬上限；最老优先把新任务的现场损失风险放在后面。
- 文件缺席静默使用缺省；坏 JSON、非法数值、负值或任一字段缺失时整份降级缺省，并且每次装载只告警一次，沿用 `pipeline-config.json` 的降级口径。`0` 是合法显式配置，便于立即回收或清零容量策略。

## 测试清单

新增 `src/app/__tests__/task-workspace-gc.test.ts`，共 12 条：

1. 终态加超期：即使低于容量上限仍删除、登记迁成 `reclaimed`，并保留 `execution`。
2. 活跃租约：超期也跳过，目录与登记不动，跳过原因写入返回值和日志。
3. `running`：跳过。
4. `queued`：跳过。
5. `awaiting_approval`：跳过。
6. 容量触发：三个未超期目录按最老优先删到上限以内。
7. 重复 GC：不重复删除、不重复计数。
8. 坏 JSON：整份降级缺省且一次告警。
9. 缺字段：整份降级缺省且一次告警。
10. 非法负值：整份降级缺省且一次告警。
11. 目录缺失：走 degraded 跳过路径，不伪造 `reclaimed`。
12. 真实 git：GC 后分支仍在，同分支新派单接回旧 HEAD，新登记指向新任务工作区路径。

验证记录：

- `npx jest src/app/__tests__/task-workspace-gc.test.ts --runInBand --silent`：12/12 通过。
- 既有工作区生命周期、分支探针、落账接线回归：22/22 通过。
- `npm run typecheck`：0 错。
- 全量 `npx jest --silent` 第一轮：0 失败；689 套通过、1 套跳过，11345 条通过、19 条跳过，1 个快照通过（161.867s）。末尾另有 worker 未优雅退出警告（本单未展开归因），退出码为 0。
- 全量 `npx jest --silent` 第二轮（防偶发）：0 失败；689 套通过、1 套跳过，11345 条通过、19 条跳过，1 个快照通过（109.742s）。
- 改动文件 ESLint：0 错；`src/app/__tests__` 按项目既有忽略规则不参与 ESLint。

## 接线建议

最合适的位置是 **Node service 组合根中、任务执行服务完成启动之后**，由父会话决定接人工维护命令或单实例周期调度，而不是放进 `prepare / settle`：这样 GC 不会在派单或收尾的关键路径上扫描大目录，也能复用同一个 `dataDir` 和日志口。

接线时必须注入两个只读真相口：

- `getTaskStatus`：按任务 id 查任务库或等价完整任务读口，不只读有容量裁剪的 `WorldState.tasks`；查不到必须跳过。
- `hasActiveLease`：由任务执行服务暴露 running、审批续段、停止收尾中等在途租约的只读查询。该查询口适合随组合根装配另单加入 `task-service`；本单遵守并行边界，没有修改它。

周期触发还需保证同一 `dataDir` 只有一个 GC 调度者，并在服务停止时取消定时器。调用方应记录结构化返回值，容量仍超标但剩余项全因活跃租约或非终态跳过时，不把本次 GC 误报为已经降到上限。

## 真机留待父会话

本单未对 `/home/hotjp/Work/stratix-autopilot-data/task-workspaces` 的 82G / 552 个真机工作区执行 GC；真机执行前后磁盘对照、释放量与登记抽验留给父会话。
