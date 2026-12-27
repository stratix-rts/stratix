# 交付报告 · task_1796772010500_5 · 拆解子任务继承父任务 units + 已拆解的父任务不进就绪队列

编组任务 `mission_1796651361123_12`（P1）· 角色：筑衡 · 轮次：第 1 轮（非返修）

## 0. 既有断言冲突（合同 §3 要求单列）

**无。** 没有改动、没有改钉任何既有断言。核对过程：core 既有用例的 `spec()` 与引擎既有用例的
`childSpec()` 都显式带 `unitIds: []`；MCP 既有 decompose 用例的父任务都是不带单位的 draft
（`callCreate` 没传 `units`），没有任何一条既有断言钉「没传 units ⇒ draft」。
验收第 2 条 `Tests:` 基线 441 → 改后 451，增量 10 = 新增用例数（core 6 + MCP 2 + governance 2），没有既有用例被吃掉。

## 1. 身份与现场

- **开工输出**（任务工作区内）：
  - `pwd` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796772010500_5/worktree`
  - `git rev-parse --abbrev-ref HEAD` → `autopilot/mission-decompose-inherit-units`
- 模型标识：`newapi/glm-5.4`（运行时上下文自报）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）。
- 基线：`origin/master` = `6fe06ba3` = 开工时 HEAD，`git log HEAD..origin/master` 为空（漂移 0）。
- 任务号：`task_1796772010500_5`（取自派单信封，与 worktree 目录名一致；**未从数据目录核实** —— 合同不许打开专用实例的数据目录）。
- 时间：任务在 Stratix 快照里记为 12-09 07:20 创建；结束时间以 Stratix 回执为准，本报告不自记起止耗时。

## 2. 改动文件（10 个，全部在写范围内）

| 文件 | 改动 |
|------|------|
| `packages/task-engine/src/decomposition.ts` | `MissionDecompositionSpec.unitIds` 改可选（`:76`）；`:173` 的归一 `raw.unitIds ?? []` 字面未动 |
| `src/core/mission/manager.ts` | ① 继承 + 对账（`:520-526`）；⑥ 子任务之后再用父任务同步一遍（`:593-596`）；info 通知（`:623-624`） |
| `src/stratix-gateway/mcp/tools/mission.ts` | 保留「没传」（`:1727`、`:1770`）；描述改新口径（`:467`、`:503`）；`dropped_units` 按继承名单对账（`:756`） |
| `src/stratix-gateway/mcp/tools/governance.ts` | `confirmableReady`（`:54`），`stratix_mission_ready` 用它（`:59`）、描述补一句（`:80`）；副驾摘要 ready 段同口径（`:275`、描述 `:241`） |
| `src/core/__tests__/mission.test.ts` | 追加 6 条（`describe` 在 `:967`） |
| `src/stratix-gateway/mcp/__tests__/mission.test.ts` | 追加 2 条（`:1583`、`:1647`） |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | 追加 2 条（`describe` 在 `:276`） |
| `packages/task-engine/tests/decomposition.test.ts` | 追加 1 条（`:256`） |
| `docs/MCP-SPEC.md` | 头部 v1.22 → v1.23（`:3`）；§2.21 描述与 inputSchema（`:1186`）；§3.2 新增一行（`:1509`）；§5.5 新增 v1.23（`:1727`） |
| `reports/weak-model/mission_decompose_inherit_units.md` | 本报告 |

硬性要求核对：`createMission` 的 draft / pending 判据未动；`validateMissionDecomposition` 的 DAG / 合同校验未动（只改了类型与一行文档注释）；未新增依赖；`packages/task-engine/src/mission-machine.ts`、`index.ts` 未碰。

## 3. 做法与选型

**A（继承）选了「在 core 继承」**：`decomposeMission` ① 里 `spec.unitIds === undefined` ⇒ 取 `parent.unitIds` 再对账
（`manager.ts:522-523`），归一后的 spec 一律带确定的 `unitIds`。没选「在 `materializeMissionDecomposition` 里取 `input.parent.unitIds`」，理由：

1. 继承来的名单必须对着战场上的单位对账（合同用例 ⑤ 要求 dropped 报数）—— 包不认识单位，对账本来就在 core；
2. 在引擎里继承要让「没传」穿过 `validateMissionDecomposition` 的归一（`MissionDecompositionChild.unitIds` 也得改可选），
   而 `materializeMissionDecomposition` 会把归一后的 children 再喂一遍 validate —— 改动面更大，还贴着「不改 validate 校验」那条硬线；
3. 引擎侧只需把类型放宽，`:173` 一个字不用动。

结果：没传 units 的子任务相位 `pending`、`unitIds` = 父任务有效单位；父任务没有可继承的（自己 draft，或单位都已不在战场上）⇒ 子任务仍 draft，
并播报一条 **info** Notice（见偏差 3）。没建新文件 `mission-decompose-inherit.test.ts`，core 用例追加在 `mission.test.ts` 末尾（复用 `setup` / `spec`）。

**B（单位占用）**：⑥ 改成 `syncUnitMissions(子任务 reduce 的结果, materialized.parent)`（`manager.ts:593-596`）。子任务的 `unitIds` 照常带这些单位。
父任务名单之外、被子任务显式指派的单位仍归那个子任务（既有口径不变，用例 ④ 一起钉了）。

**C（MCP）**：`readDecomposeChildren` 不再 `?? []`，没传就不往 spec 放 `unitIds` 键（`mission.ts:1770`），显式 `[]` 照旧放空数组；
描述 `:467` 与 inputSchema `:503` 改成新口径。回执每个子任务的 `phase` 与 `unit_ids` 是既有字段、如实带出（**字段名没改**，见偏差 6）。

**D（就绪队列）**：`confirmableReady(queue)` 过滤带 `decomposition` 的任务，`stratix_mission_ready` 的 `items` / `returned` 用它；
`in_progress` / `capacity_available` 不动（数的是 confirmed / running）。`stratix_mission_status` 未改。

**E（文档）**：见上表。`docs/MCP-SPEC.md` 里 **没有** `stratix_mission_ready` 的章节（`grep -n -i "mission_ready"` 0 命中），
ready 那句落在 §2.21 描述、§3.2 新增行与 v1.23 变更行里（见偏差 14）。

## 4. 新增用例（11 条；另有引擎 1 条不在验收命令覆盖内，见偏差 4）

`src/core/__tests__/mission.test.ts`（`describe`「manager.decomposeMission：没传 units 的子任务继承父任务并落 pending」）：

1. 父任务带 1 个单位、6 个子任务都没传 units ⇒ 全部 pending、`unitIds` 等于父任务的（回执与落库逐条一致；无 dropped、无「没继承到」播报）
2. 其中一条显式 `units: []` ⇒ 那一条 draft，其余 pending；不播报「没继承到」
3. 父任务也是 draft（没单位）⇒ 子任务仍 draft，播报 **info** 通知（含「2 个子任务」）
4. 拆解后 `unit.missionId` 仍是父任务 id；父任务名单外的单位（u3）仍归显式指派它的子任务
5. 父任务 units 里有一个已不存在（u2 离线）⇒ 继承时被剔掉、播报「2 个不存在的单位」，其余（u1）照常继承并落 pending
6. 父任务单位全部已不存在 ⇒ 继承名单被剔空：子任务 draft，dropped 与「没继承到」都播报

`src/stratix-gateway/mcp/__tests__/mission.test.ts`：

7. children 不带 units ⇒ 回执 `phase=pending`、`unit_ids` = 父任务单位；载荷里没有 `unitIds` 键、显式 `[]` 是空数组；单位仍挂父任务；
   没带依赖的子任务 `stratix_mission_confirm` ⇒ `{ phase: 'running', confirmed: true }`；带依赖的 ⇒ `{ phase: 'pending', confirmed: false }`
8. 父任务的单位在拆解前离线 ⇒ 继承时被剔掉，`dropped_units` = 2（按继承名单报数）

`src/stratix-gateway/mcp/__tests__/governance.test.ts`：

9. 已拆解的父任务不在 `stratix_mission_ready`；它的 pending 子任务在（依赖满足时），被依赖挡住的子任务不在
10. 副驾摘要 ready 段与 `stratix_mission_ready` 同口径

`packages/task-engine/tests/decomposition.test.ts`：

11. spec 缺 `unitIds` ⇒ 归一成空列表、子任务 draft（引擎自己**不**继承，继承是 core 的事）

## 5. 变异抽检（6 处，全部被杀；每处 `cp` 备份 → 精确替换恰好 1 处 → 跑用例 → 还原 → `cmp` 逐字节一致；收尾 `sha256sum -c` 三份源文件均「成功」）

| # | 改坏的那一行 | 跑的用例 | 结果 |
|---|------------|---------|------|
| M1 | `manager.ts:523` `inherits ? parent.unitIds` → `inherits ? []`（去掉 A 的继承） | core `-t 继承父任务并落 pending` | 退出码 1，5 红（含合同第 1 条①） |
| M2 | `manager.ts:593-596` 还原成只 reduce 子任务（去掉 B 的父任务再同步） | 同上 | 退出码 1，1 红（合同第 1 条④） |
| M3 | `mission.ts:1770` `...(units ? { unitIds: units } : {})` → `unitIds: units ?? []` | MCP `-t 不带 units` | 退出码 1，1 红 |
| M4 | `governance.ts:54` 过滤 → 原样 `return queue.ready` | governance `-t 就绪队列` | 退出码 1，2 红 |
| M5 | `mission.ts:756` `?? parent.unitIds` → `?? []` | MCP `-t 离线` | 退出码 1，1 红 |
| M6 | `manager.ts:624` `if (uninherited > 0)` → `&& false` | core `-t 继承父任务并落 pending` | 退出码 1，2 红 |

## 6. 验收命令（最后一次代码改动之后的一轮；日志在 `/tmp/dec_v1..5.log`）

| # | 命令 | 退出码 | 关键行 |
|---|------|-------|--------|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | **0** | `error TS` 0 条 |
| 2 | `npx jest packages/task-engine src/core/__tests__/mission.test.ts src/core/__tests__/mission-decompose-inherit.test.ts src/stratix-gateway/mcp --runInBand` | **0** | `Test Suites: 23 passed, 23 total`；`Tests: 451 passed, 451 total`（基线 23 / 441） |
| 3 | `npx jest src/architecture --runInBand` | **0** | `Test Suites: 5 passed, 5 total`；`Tests: 31 passed, 31 total`（基线相同） |
| 4 | `npx jest --maxWorkers=4` | **0** | `Test Suites: 1 skipped, 539 passed, 539 of 540 total`；`Tests: 19 skipped, 8768 passed, 8787 total`；`Time: 63.852 s`（跑前 `nproc` = 20） |
| 5 | `git diff --check` | **0** | 无输出（提交后另跑带范围的，见 §9） |

基线：开工前跑了第 1、2、3、5 条（全绿，退出码均 0）；**第 4 条（全量）没留基线**，只在改后跑了一轮（全绿）。

额外自查（不在验收清单里）：

- `npx jest --config jest.config.cjs`（在 `packages/task-engine` 下，引擎自己的配置）：退出码 0，`Test Suites: 7 passed`，`Tests: 89 passed, 89 total`。
- `npx eslint --max-warnings 0` 四个改动的源码文件：退出码 0。
- `npx jest --listTests`（第 2 条的范围）：**23 个文件，全部在 `src/` 下，没有一个在 `packages/`**（见偏差 4）。

## 7. 真实输出（经真 core 运行时走 MCP，一次性探针脚本在 `/tmp`，不进仓库）

输入：`stratix_mission_create`（带 1 个单位 `unit_kimi`，`auto_confirm: false`）→ `stratix_mission_decompose` 三个子任务，
前两个不传 `units`（`implement` 依赖 `research`），第三个显式 `units: []`。

```
parent {"mission_id":"mission_1796773057637_1","phase":"pending"}
children(key | phase | unit_ids)
  research | pending | ["unit_kimi"]
  implement | pending | ["unit_kimi"]
  verify | draft | []
dropped_units 0 parent_phase pending
unit_kimi.missionId === parent_id: true
confirm research -> {"phase":"running","confirmed":true}
confirm implement (前置 research 在跑) -> {"phase":"pending","confirmed":false}
stratix_mission_ready items -> []
```

（`stratix_mission_ready` 为空是对的：父任务已拆解不列，`research` 已 running，`implement` 被依赖挡着，`verify` 是 draft；
「已拆解父任务不列、它的可开工子任务在」的正向断言在 governance 用例 9。）

## 8. 偏差（合同没写或只写了一半的地方，按标题目标补的；请父会话裁决）

1. **副驾摘要的 ready 段一起过滤了**（`governance.ts:275`）。合同 D 只点名 `stratix_mission_ready`；但 `stratix_copilot_status` 的
   `ready` 段读的是同一份队列，不过滤的话两个读口对同一队列给出不同答案，副驾照着摘要去 confirm 父任务就绕开了 D 想堵的口子。
   不要的话把 `:275` 改回 `queue.ready` 并删 governance 用例 10 即可（M4 会提醒）。
2. **MCP 回执的 `dropped_units` 对没传 units 的子任务按父任务名单对账**（`mission.ts:756`）。合同只说「如实带出」；
   不这么做的话 core 播报「已忽略 N 个不存在的单位」而回执说 0。
3. **「`dropped_units` 旁的一条日志」做成了 info 级 Notice**，不是 warn：world-sync 端点把命令后新增的 warn / error Notice
   当成 core 拒绝的证据（`src/stratix-gateway/api/websocket/world-sync/endpoint.ts` 的 `findRejectionNotice`），warn 会把一次成功的拆解报成被拒。
4. **验收第 2 条里的 `packages/task-engine` 模式命中 0 个文件**：根 jest 配置的 `roots` 只有 `tests/` 与 `src/`。
   引擎用例只能用包自己的配置跑（见 §6 额外自查，全绿）；新增的引擎用例 11 **不被五条验收命令覆盖**，全量 jest（第 4 条）同样不含引擎用例。
5. **环境事实（复核的人一定会踩）**：worktree 的 `node_modules` 是指向 `/home/hotjp/Work/stratix-autopilot/node_modules` 的软链，
   `tsc -p tsconfig.json` 跟着真实路径读到的是**自动驾驶检出**里旧构建的 `packages/task-engine/dist/cjs/*.d.ts`（本单把 `unitIds` 改成了可选，
   旧声明里它是必填）。沿用 task_267_01 的做法，在本 worktree 建了
   `src/node_modules/@stratix-rts/task-engine -> ../../../packages/task-engine`（gitignore 已覆盖，`git status --short` 不出现），
   建后 `--listFiles` 确认 tsc 读的是本 worktree 的 dist。合并后主检出 / 自动驾驶检出要重建 engine dist，否则运行期仍跑旧包。
6. **回执字段名是既有的 `unit_ids`**，没有改名成 `units`（合同写的是「`units` 与 `phase` 如实带出」；改名会破既有回执形状）。
7. **用例是改完实现后补的**，不是先红后绿；红绿证据来自 §5 的变异抽检。
8. **文档落点**：`docs/MCP-SPEC.md` 没有 `stratix_mission_ready` 章节，ready 那句落在 §2.21 / §3.2 / §5.5；
   版本号抬到 v1.23 并加了一行变更记录（沿用 `3bf039f8` 加行同时抬头部的做法）。

## 9. 已知限制与未验证项

- **已拆解的父任务不会自动关单**（本单没做「最后一个子任务 done 时自动关父任务」）。而且比合同写的多一步：`complete` 只认 `running`，
  停在 `pending` 的父任务要先 `stratix_mission_confirm` 进 `running` 才能关，不打算收尾的用 `stratix_mission_cancel` 撤掉。
  探针实测：子任务全部 done 后 `completeMission(父)` → `null`；`decideMission(父, accept)` → `running`；再 `completeMission(父)` → `done`。
  **没验**：confirm 父任务这一步有没有副作用（父任务自己进 running、单位还挂在它名下，会不会被别的流程当成在办的活）。
- 副驾摘要的 `blocked` 段仍会列出「带未满足依赖的已拆解父任务」（没动，合同只说就绪队列）。
- B 的副作用：父任务再同步会让「在父任务名单上、但此前被别的任务最后同步占走」的单位改挂回父任务（`syncUnitMissions`「最后同步生效」的既有取舍）。
- 其它 `decomposeMission` 调用方（`src/app/services/team-plan-execution.ts`，传的是显式 `unitIds`）行为应不变，但没有差分测试证明；
  它们不走「没传」路径，`src/app` 相关用例在全量 jest 里全绿。
- world-sync WebSocket 面的 `mission.decompose` 没单独测：载荷经 JSON 传输时 `unitIds` 键缺省保持缺省是推理（JSON 不会造出 `undefined` 键），未实测。
- 真机没跑（合同不许碰专用实例）。§7 的探针跑在本 worktree 的源码上，但运行期加载的引擎包是自动驾驶检出的旧 dist（引擎逻辑本单未改，只改了类型）。
- 提交后的带范围空白检查 `git diff --check origin/master..HEAD` 与 `git status --short` 为空：见本轮提交后的实际输出（报告写在此前，不预填结果）。
- 一次通过率：待父会话复核。
