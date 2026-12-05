# task_200 · 旧 IPC 副本过滤如实降级（R2）

## 执行记录

- LRA：`task_200`；worker：`kimi` CLI；弱模型：`glm-5.3-flash`。
- 分支：`autopilot/task-200-legacy-read-degrade-r2`。
- 原始基线：`c62ea89de6a8ea3a4a1cfa11ea6eb24803acabc1`；返修 base：`d044edff1a38c6203ce60f43f68732c7e7f2e5ab`。
- 首轮开始时间：约 2026-12-05 12:36:03 CST（epoch ms `1796445363977`）；本轮验收完成时间：2026-12-05 12:42:28 CST。
- 首轮因父会话单次 CLI `timeout_ms=180000` 上限在 180 秒处 timeout；本 R2 是第 1 轮带差异返修。首轮 WIP 不计一次通过，本轮保留并复核其差异，没有推倒重写。
- 返修轮数：1；越界次数：0；人工介入次数：0。
- 本轮未发现需要修复的真实实现或测试失败，因此未改动首轮实现与测试，只补交本报告并实际执行验收。
- 未 push、未开 PR、未 merge、未 rebase，未 amend 首轮 WIP，未写主检出或其它任务目录。

## 实现与行为契约

- `createTaskRecordPort.loadTasks` 每次调用只读取一次 `options.getInstanceId?.()`，service 请求与本地回退判断共用同一 `instanceId` 快照。
- 注入 `getInstanceId` 时，service 收到第三参 `{ instanceId: instanceId ?? undefined }`；未注入时仍按原二参调用 service。
- service 成功时直接返回，不进入旧 IPC 回退；远程模式、写路径与 `loadTaskStats` 行为不变。
- service 不可用且准备进入本地旧 IPC 回退时，非空 `instanceId` 会导致 `ok=false`，error 明确包含 `legacy IPC game:loadTasks does not support instanceId filtering（副本过滤）`，结果不含 `tasks`，legacy `loadTasks` 调用次数为 0。
- 无 service 的 scoped 本地组合采用同一失败契约。
- 未注入 `getInstanceId`，或其返回 `null` / `undefined` / 空串时，仍按原二参 `legacy.loadTasks(characterId, limit)` 回退。
- 没有给旧 IPC 增加过滤能力；公开 API 形状不变，相关注释已说明 scoped 回退会如实失败。

## 测试覆盖

- service 失败后 scoped 回退被拒绝：断言失败、无 `tasks`、legacy 0 调用，并通过会改变当前副本的 getter 验证单次快照同时用于 service 与错误结果。
- 无 service 时 scoped 本地组合同样如实失败，legacy 0 调用。
- `it.each([null, undefined, ''])` 锁定三类未过滤值仍走旧 IPC 二参回退。
- 既有测试继续覆盖 service 成功不回退、远程模式不回退、写路径只走 service，以及任务统计回退行为。

## 改动文件

- `src/app/services/persistence/task-service-client.ts`（首轮 WIP，本轮复核保留）
- `src/app/__tests__/persistence/task-service-client.test.ts`（首轮 WIP，本轮复核保留）
- `reports/weak-model/task-200.md`（本轮新增）

## 实际验收命令与结果

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/app/__tests__/persistence/task-service-client.test.ts --runInBand --silent` | 退出码 0；1/1 suite、22/22 tests passed，0 snapshots。 |
| `npm run typecheck` | 退出码 0。 |
| `npm run typecheck:app` | 退出码 0。 |
| `npm run typecheck:tests` | 退出码 0。 |
| `npx eslint src/app/services/persistence/task-service-client.ts src/app/__tests__/persistence/task-service-client.test.ts` | 退出码 0；0 errors、1 warning。测试文件因既有 ignore 配置被忽略，实现文件无警告。 |
| `git diff --check` | 退出码 0。 |

以上均为本 R2 亲自执行的结果；首轮父会话诊断不计入本轮验收。本 worker 未运行全量 Jest，不将其记为通过。

## 已知限制

- 旧 IPC 本身仍不支持 `instanceId` 过滤；scoped 且 service 不可用时按设计失败，不会返回跨副本任务。
- 未过滤读取保留旧 IPC 的既有行为，本单不改变其数据范围。
- 本轮是代码与定向自动化验收，未做真机 IPC 联调。
- 本报告不声称已经 push、开 PR、merge、rebase、发版或完成全量 Jest；这些后续步骤由父会话独立执行。
