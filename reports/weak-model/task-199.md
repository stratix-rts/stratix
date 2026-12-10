# task_199 · 客户端任务读口携带当前副本

## 执行记录

- worker：`kimi` CLI；model：`glm-5.3-flash`。
- 分支：`autopilot/task-199-client-read-instance`。
- 基线：`5fe46572e6db111a334f3ce4f5ad0d005c4b6dc0`（与派单时 `origin/master` 一致）。
- 开始时间：2026-12-05 11:39:12 CST；验收完成时间：2026-12-05 11:44:40 CST。
- 返修轮数：1（仅修正 ESLint 指出的两处 import 排序 / 分组）；越界次数：0；人工介入次数：0。
- 未 push、未开 PR、未 merge、未 rebase，未写主检出或其它任务目录。

## 实现与行为契约

- `TaskRecordApi.loadTasks` 增加可选第三参 `InstanceReadOptions`，旧二参调用保持兼容。
- service 客户端用 `URLSearchParams` 拼接非空 `limit` / `instanceId`；角色 id 继续单独 `encodeURIComponent`。未传 options、`instanceId` 为 `undefined` 或空串时不带 `instanceId` 键。
- `createTaskRecordPort` 在每次 service 读取时调用 `getInstanceId`，不会冻结工厂创建时的副本；未注入时仍按原二参调用 service。
- `main-entry.ts` 注入 `getInstanceId: () => scopeOf(worldStore.getState().activeInstanceId)`，复用 `scopeOf` 将 `null` 归为 `wsp_sandbox`。
- 旧 IPC 回退仍只调用 `legacy.loadTasks(characterId, limit)`；DAO、service HTTP 路由、任务统计、`expEvents`、world/bridge 与 HUD 均未改。

## 测试覆盖

- 精确断言 `limit=20` 与 `instanceId=wsp_a` 的 query 值。
- 覆盖含斜线、中文、空格及 query 保留字符的副本 id，验证解码后原值不变，并验证角色 id 独立转义。
- 覆盖未传 options 与 `instanceId: undefined`，均不产生 `instanceId` 查询键。
- 可变 `getInstanceId` 第一次返回 A、第二次返回 B，断言两次 service 调用分别收到 `wsp_a` / `wsp_b`。
- 既有本地回退测试继续通过，并用 Jest mock 参数断言旧 IPC 只收到两个参数。
- 新增组合根静态契约测试，锁定 `scopeOf` 同源导入和真实 `createTaskRecordPort` 接线。

## 改动文件

- `src/app/services/persistence/task-record.ts`
- `src/app/services/persistence/task-service-client.ts`
- `src/app/main/main-entry.ts`
- `src/app/__tests__/persistence/task-service-client.test.ts`
- `src/app/__tests__/persistence/task-instance-read-wiring.test.ts`
- `reports/weak-model/task-199.md`

## 实际验收命令与结果

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/app/__tests__/persistence/task-service-client.test.ts src/app/__tests__/persistence/task-instance-read-wiring.test.ts --runInBand --silent` | 返修后复跑退出码 0；2/2 suites、19/19 tests passed，0 snapshots。 |
| `npm run typecheck` | 返修后复跑退出码 0。 |
| `npm run typecheck:app` | 返修后复跑退出码 0。 |
| `npm run typecheck:tests` | 返修后复跑退出码 0。 |
| `npx eslint src/app/services/persistence/task-record.ts src/app/services/persistence/task-service-client.ts src/app/main/main-entry.ts src/app/__tests__/persistence/task-service-client.test.ts src/app/__tests__/persistence/task-instance-read-wiring.test.ts` | 首轮 2 errors（import/order）；返修后退出码 0，0 errors、2 warnings。两个测试文件均因既有 ignore 配置被 ESLint 忽略，三个实现文件无警告。 |
| `git diff --check` | 退出码 0。 |

本 worker 未运行全量 Jest，不将其记为通过；父会话的全量验收由父会话独立执行。

## 已知限制

- 本单只接通 service 主路；旧 IPC 回退路保持原二参调用和原行为，其如实降级留给 task_200。
- 未做视觉 / 布局改动，未制造 A/B 截图；动态副本行为由客户端与组合根测试覆盖。
- 本报告不声称已经 push、开 PR、merge、rebase、发版或完成全量 Jest。
