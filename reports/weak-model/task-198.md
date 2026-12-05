# task_198 · service 任务读口按 instanceId 过滤

## 执行记录

- worker：`kimi` CLI；弱模型：`glm-5.3-flash`。
- 分支：`autopilot/task-198-service-read-instance`。
- 基线：`e88185c6eb8f5fd933bfcdd9d89257090643e409`（与当时 `origin/master` 一致）。
- 开始时间：2026-12-05 10:37:19 CST；验收完成时间：2026-12-05 10:41:41 CST。
- 返修轮数：0；越界次数：0；人工介入：0。
- 未 push、未开 PR、未 merge、未 rebase，未写主检出或其它任务目录。

## 实现与行为契约

- `GET /api/storage/tasks/:characterId` 新增可选 `instanceId` 查询参数。非空字符串原样传入读口；缺省、空串及其它查询值形状均视为未过滤。
- `StorageReadPort.loadTasks` 与 `ServiceStorage.loadTasks` 增加可选第三参 `options?: InstanceReadOptions`，既有只传 `characterId` / `limit` 的调用保持可用。
- service 将 options 原样传给既有 `loadRecentTasks(db, characterId, limit, options)`，复用 DAO 的 `instanceScopeWhere`；未新增 SQL、状态机、Electron 依赖或 core IO。
- 带非空 `instanceId` 时只返回该副本任务；缺省或空串时读取全部副本。DAO 既有默认沙盒 COALESCE 语义不变。
- 未修改 DAO 及其既有测试：所需过滤实现和回归已经存在。

## 测试覆盖

- 路由单测用真 Express/fetch 和假 port，锁住 `limit=7&instanceId=wsp_a` 的精确透传，以及缺省、空串时的未过滤 options。
- service 读路由测试用真 SQLite、写 API、读 API，在同一角色下写入 `wsp_read_a` / `wsp_read_b` 两个副本的任务；分别过滤时只读各自任务，缺省及空串读取包含既有任务在内的全部三行。
- 同一测试直接调用旧式 `storage.loadTasks('char-read')`，验证未传 options 的调用仍读全部副本。

## 实际验收命令与结果

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/stratix-gateway/api/routes/__tests__/storage.test.ts src/stratix-gateway/service/__tests__/storage-read-routes.test.ts src/app/__tests__/persistence/task-instance-id.test.ts --runInBand --silent` | 退出码 0；3/3 suites、19/19 tests passed，0 snapshots。 |
| `npm run typecheck` | 退出码 0。 |
| `npm run typecheck:app` | 退出码 0。 |
| `npm run typecheck:tests` | 退出码 0。 |
| `npx eslint src/stratix-gateway/api/routes/storage.ts src/stratix-gateway/service/storage.ts src/stratix-gateway/api/routes/__tests__/storage.test.ts src/stratix-gateway/service/__tests__/storage-read-routes.test.ts src/app/__tests__/persistence/task-instance-id.test.ts` | 退出码 0；0 errors、3 warnings。三个测试文件均因既有 ignore 配置被 ESLint 忽略；两个实现文件无警告。 |
| `git diff --check` | 退出码 0。 |

本 worker 未运行全量 Jest，不将其记为通过；父会话的全量验收由父会话独立执行。

## 已知限制

- 本单只完成 service HTTP 读口的可选过滤；客户端 `task-service-client.ts`、渲染层和旧 IPC 回退路均未改，客户端尚不会自动携带当前副本 id。
- 非字符串或空串 `instanceId` 不报错，按本单契约视为未过滤；`limit` 的既有校验与收紧规则不变。

## 父复核记录（收口）

- 父会话已亲自逐行复核实现、测试和调用契约：可选 `instanceId` 从 HTTP 路由经 ServiceStorage 传到既有 DAO；缺省或空串保持全副本读取，旧式二参直调保持兼容。
- 未修改客户端、旧 IPC、DAO、core、状态机或 UI，符合 task_198 的第一刀边界。
- 一次通过率：**首轮 0 轮差异返修通过父复核**。本次仅追加报告收口记录，不计为代码返修。

### 父复核实际验收结果

| 命令或检查 | 真实结果 |
| --- | --- |
| `npm run typecheck` | 退出码 0。 |
| `npm run typecheck:app` | 退出码 0。 |
| `npm run typecheck:tests` | 退出码 0。 |
| 相关 3 个测试 suites | 3/3 suites、19/19 tests 全通过。 |
| `npm test -- --runInBand --silent` | 退出码 0；424/424 suites，6551 passed，6 skipped，6557 total，125.57s，0 failed。 |
| `npm run build` | 退出码 0；仅有既有大 chunk 警告。 |
| 两个改动实现文件 ESLint | 0 errors / 0 warnings；worker 记录中的 3 个 warnings 均为既有测试文件 ignore 提示。 |
| `git diff --check e88185c6..HEAD` | 通过；改动严格只有 5 个合同内文件（实现 2、测试 2、报告 1），0 越界，无 UI 改动。 |

### 父复核结论

实现可由父会话合并。本报告任务不声称已经 push、开 PR、merge、发版或完成真机验证。
