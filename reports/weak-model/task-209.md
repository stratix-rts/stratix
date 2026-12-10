# task_209 R2 施工报告 — worker context 服务端水合接线（Claude 弱模型 glm-5.3-flash）

- worktree：`task-workspaces/task_1796459616835_1/worktree`（分支 `autopilot/task-209-worker-context-r2`，基线含 R1 提交 `8925a811`）
- 日期：2026-12-05
- 角色：Claude Code worker（弱模型托底验证）

## 结果速览

| 项 | 值 |
| --- | --- |
| R1 一次通过 | 否（R1 因 15 分钟 CLI 总超时结束，失败发生在写报告/收尾；本轮另有父复核阻塞差异需返修） |
| 返修轮数 | 1（本轮 R2 即第一轮返修） |
| 越界次数 | 0（改动全部落在合同允许写范围内，见下方清单） |
| 人工介入 | 0 |
| 真实耗时 | 约 4 分 10 秒（2026-12-05 16:38:46 → 16:42:56 本地时间，写报告前的 wall-clock；不含父会话排队） |
| 最终验证 | 全绿（见下方逐条命令与 exit code） |

## 本轮差异（父复核阻塞项）与修法

R1 的 `workerContext` 只是调用方手工填写的字符串：生产 `boot.ts` 只装配 `createTransport/resolveCharacter`，
`gateway/index.ts` 只把 `taskResults` / `evalLoops` 传给路由，没有任何生产路径从真实 MissionBrief /
TaskResultEnvelope 水合父/兄摘要 —— 调用方可以伪造父/兄交付内容。

R2 修法（最小变更）：

1. 新增 `src/app/services/worker-context-resolver.ts`（app/gateway 组合边界的可注入 resolver）：
   - `parseWorkerContextRequest`：调用方请求合同 = 只信 id（`parentTask.taskId` = 父 mission id、
     `completedSiblings[].taskId`）+ 可选 `projectGoal`；调用方传入的 `title` / `contractSummary` /
     `deliverySummary` 一律**忽略、不透传**（伪造值进不了 state / prompt）；坏形状抛错 → HTTP 400 带具体原因；
     兄弟 id 一次最多 20 个（防无限 IO），重复 id 去重。
   - `createWorkerContextHydrator`：注入 `getMission`（真实 MissionView）/ `getTaskResult`（真实结果信封）/
     `getTask`（task 记录，可选）。父 = title + MissionBrief 四段的有界合同摘要；兄弟 = 只有真实
     `status === 'completed'` 才放行，交付摘要只含结构化事实（status / 改动文件（≤12 条+总数）/ 新增未跟踪 /
     验证命令与 exit/passed/failed）。父 mission 缺失、兄弟缺失、兄弟未完成 → `WorkerContextHydrationError`。
   - 职责分层：`worker-context.ts` 纯函数零 IO 保持不动（只更新合同注释）；水合不做预归一 —— 归一唯一关口在
     `eval-optimize-loop.start`（预归一会让二次归一把 `omittedSiblings` 省略计数清零，这是本轮发现的真实坑）。
2. `POST /api/tasks/:id/evaluation` 生产路由接线（`tasks.ts`）：`start` 之前水合；水合失败 / 父缺失 / 兄弟缺失 /
   兄弟 running → 显式 HTTP 400，实现器不启动；未接水合口但带 `workerContext` → 503（不静默丢上下文照跑）；
   不带 `workerContext` 的旧调用保持兼容（水合口参数缺省 null）。
3. `stratix-gateway/index.ts` 生产装配：`getMission` 读 service 进程那份 core store 的真实 missions；
   `getTask` 先读 store 内存态、缺了再读 SQLite（`loadTaskById`，与 jointDebug 同口径）；`getTaskResult`
   复用同一个 `taskResults`。不新增 MCP 工具、不改 core、不接 LRA、未动 `boot.ts`（组合件在 index.ts 一处即可）。
4. `docs/EVAL-OPTIMIZE-LOOP.md`：改写为「id 由调用方给、事实由服务端水合」，删除「服务只原样信任调用方摘要」
   的旧合同（含 HTTP 示例改为 id-only）。

未动 `eval-optimize-agent.ts` / `eval-optimize-loop.ts` 逻辑与既有 R1 测试断言（续会话、跨任务隔离、
白名单/截断实现经复核无真实缺陷，按合同保留）。

## 允许写范围核对（git status 全量）

- `src/app/services/worker-context-resolver.ts`（新增，合同允许）
- `src/app/services/worker-context.ts`（仅合同注释）
- `src/app/services/eval-optimize-loop.ts`（仅 `workerContext` 输入合同注释）
- `src/app/__tests__/eval-optimize-api.test.ts`（重写 R1 第二个用例为 R2 水合回归 + 新增 503/旧调用兼容用例）
- `src/stratix-gateway/api/routes/tasks.ts`
- `src/stratix-gateway/index.ts`
- `docs/EVAL-OPTIMIZE-LOOP.md`
- `reports/weak-model/task-209.md`（本文件）
- 未改：`eval-optimize-agent.ts`（无需）、`service/boot.ts`（无需）、其余一切。`git diff --check` 干净。

## 必须新增的真实回归证据（全部落在 `eval-optimize-api.test.ts`）

1. **服务端水合反伪造**：调用方传伪造/空 `title`/`contractSummary`/`deliverySummary`，HTTP 200 后
   `state.workerContext` 与实现者 prompt 出现**真实** `MissionView` title + MissionBrief 四段
   （REAL-REQUIREMENTS/ACCEPTANCE/DELIVERABLES/CONSTRAINTS）与**真实** completed
   `TaskResultEnvelope` 交付事实（status=completed、`src/real-sibling.ts (+10/-2)`、`npm run real-test → exit=0`）；
   `JSON.stringify(state)` 与 prompt 均**不含伪造值**；重复兄弟 id 去重；只读展开口带真实 id。
2. **显式拒绝且实现器未启动**：父 mission 缺失（`mission-missing`）、兄弟缺失（`sib-missing`）、
   兄弟 running（`sib-running`）、兄弟 id 超 20 个、坏形状（`completedSiblings` 非数组）→ 全部 HTTP 400
   带具体原因，且实现器 spawn 计数不增加（拒绝发生在 `evaluationLoops.start` 之前）。
3. **旧调用兼容**：不带 `workerContext` 的 POST 照常启动真实循环（R1 第一个 halt 用例原样保留并通过）；
   未接水合口的路由带 `workerContext` → 503（显式，不静默丢）。
4. R1 续会话与跨任务隔离测试（agent 套件）原样通过，未删未放宽。

## 真实验证执行记录（逐条，含 exit code）

| # | 命令 | exit code | 结果 |
| --- | --- | --- | --- |
| 1 | `npm run typecheck` | 0 | 通过 |
| 2 | `npm run typecheck:app` | 0（第一次 2：测试文件类型字面量少一个 `}` 的语法错；修复后通过） | 通过 |
| 3 | `npm run typecheck:tests` | 0（同上，与 2 同一个语法错，修复后通过） | 通过 |
| 4 | `npx jest --runInBand src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/eval-optimize-api.test.ts src/app/__tests__/eval-optimize-loop.test.ts` | 0 | **3 suites / 24 tests 全过**（R1 为 23；本轮 API 用例 2→3，净增 1） |
| 5 | `npx eslint --max-warnings 0 src/app/services/worker-context.ts src/app/services/worker-context-resolver.ts src/app/services/eval-optimize-agent.ts src/app/services/eval-optimize-loop.ts src/stratix-gateway/api/routes/tasks.ts` | 0 | 通过（新增 resolver 一并检查） |
| 6 | `git diff --check` | 0 | 干净 |

补充如实记录：

- 测试文件（`__tests__`）在 eslint 配置的 ignore 列表里，带它跑 eslint 会报 "File ignored" warning 撞
  `--max-warnings 0`（exit 1）；按合同命令 #5 的文件清单（不含测试文件）执行即 exit 0。
- 额外自查：`npx eslint --max-warnings 0 src/stratix-gateway/index.ts` → exit 1，4 条
  `import/no-named-as-default-member` warning（dotenv.config / express.static / express.json）。
  与基线版本（`git show HEAD:src/stratix-gateway/index.ts`）逐条比对为**同一批既有 warning**，
  行号偏移完全对应本次新增行数，非本轮引入。
- 提交：单个普通 commit（不 amend / 不 push / 不开 PR / 不 merge）。

## 边界与资源纪律自查

- 未调用 LRA 进程/CLI；未改门禁；未删除或放宽任何 R1 测试（agent/loop 套件零改动，API 用例按 R2 合同
  必要改写并保留原渲染/400 断言语义）。
- jest 用 `--runInBand`；typecheck / jest / eslint 全程串行，未并行跑 CPU 密集任务。
- 水合路径 IO 有界：兄弟 id ≤ 20、交付摘要文件清单 ≤ 12 条+总数、文本层上限统一由既有
  `worker-context.ts` 常量在 loop 归一关截断。
