```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797081946364_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797081946364_1
```

# 对等缺口首批 R3 返修：续 cd70995f

## 基线与提交

- 基线：`origin/master` = `3c721e44`。
- 开工第一步执行 `git cherry-pick cd70995f`，无冲突，生成 `0036de99`。
- 本报告及续做补丁将 amend 进该 cherry-pick 提交，最终保持**单提交**，父提交为 `3c721e44`；HEAD 即 `stratix/task_1797081946364_1` 分支顶端的这个 amend 提交，最终 SHA 以交付时 `git rev-parse HEAD` 为准。
- 未 push、未开 PR、未 merge；改动只落在 SPEC 允许的网关、架构测试、两份文档与本报告。

## 从 cd70995f 续做内容

1. 逐项核对通用叫停、审批、相机四件、拉取结果三件的真实 `ToolSpec`、命令派发、注册顺序与既有测试。前七件由 `cd70995f` 新增；拉取结果三件在基线已实现并注册，本轮不重复造工具。
2. 在 `docs/MCP-SPEC.md:203` 按 `DEFAULT_MCP_TOOLS` 经 `buildToolRegistry` 的实际顺序生成 **57 件注册工具矩阵**；在 `src/stratix-gateway/mcp/__tests__/registry.test.ts:130` 增加逐行一致性测试，矩阵不再靠人工记得同步。
3. 为既有拉取结果三件补齐规范：`stratix_task_result`（`docs/MCP-SPEC.md:3192`）、`stratix_task_list`（`docs/MCP-SPEC.md:3238`）、`stratix_task_wait`（`docs/MCP-SPEC.md:3287`），包含 description、inputSchema、成功返回、错误与 `TaskResultService` 映射；示例字段按 `packages/task-engine/src/result.ts` 的真实 `TaskResultEnvelope` 校对。
4. 修正 `docs/COMMAND-PARITY.md` 的 Markdown 表头分隔行与生成命令；矩阵仍与账本逐行一致。现状为 **COVERED 26 / UI_ONLY 16 / GAP 6，共 48 条 HudCommand**。
5. 通用叫停核对出两处声明缺口：`confirmed` 也属于任意非终态，补进实现描述、规范与真实 core 状态机测试（`src/stratix-gateway/mcp/__tests__/mission-halt.test.ts:105`）；handler 的“任务消失”异常实际抛 `internal_error`，补进 `errors` 与规范（`src/stratix-gateway/mcp/tools/mission.ts:1576`）。命令行为未改。
6. 清理续做触及的旧口径：相机工具头注释改为 §2.48–§2.51；默认 server 工具数改为 57；编组工具头改为八件；`MCP-SPEC` §0.3 / §3.3 不再声称相机一律不暴露；规范版本追加 v1.49，明确本轮不新增工具、不改变 inputSchema 或运行行为。
7. SPEC 要求预读的 `docs/UBIQUITOUS-LANGUAGE.md` 在本基线不存在（已实际读取并确认缺失，未伪造其内容）；报告与注释沿用现有代码中的标准术语「编组任务 / 角色任务 / 通用叫停 / 撤掉 / 受理回执 / 副本」，并给出代码位置。

## 四组工具与证据位置

### 通用叫停

- `stratix_mission_halt`：`src/stratix-gateway/mcp/tools/mission.ts:1576`；实际派发 `HudCommand.mission.cancel` 在 `src/stratix-gateway/mcp/tools/mission.ts:1642`。
- 任意非终态（含 `confirmed`）→ `cancelled` 留墓碑；不停止挂载角色任务，回执列出仍活跃的挂载任务。
- 账本：`src/architecture/command-parity-ledger.ts:33`；规范：`docs/MCP-SPEC.md:2891`；真实 core 测试：`src/stratix-gateway/mcp/__tests__/mission-halt.test.ts`。

### 审批

- `stratix_task_approve`：`src/stratix-gateway/mcp/tools/task.ts:1333`，派发 `task.approve` 在 `src/stratix-gateway/mcp/tools/task.ts:1378`。
- `stratix_task_reject`：`src/stratix-gateway/mcp/tools/task.ts:1421`，派发 `task.reject` 在 `src/stratix-gateway/mcp/tools/task.ts:1464`。
- 只认 `awaiting_approval`，分别落到 `running` / `failed`；有副本与活跃 driver 归属闸。
- 账本：`src/architecture/command-parity-ledger.ts:46-47`；规范：`docs/MCP-SPEC.md:2939`、`docs/MCP-SPEC.md:2985`；真实 core 测试：`src/stratix-gateway/mcp/__tests__/task-approval.test.ts`。

### 相机

- `stratix_camera_enter_overview`：`src/stratix-gateway/mcp/tools/camera.ts:43`，派发 `camera.overview` 在 `:66`。
- `stratix_camera_exit_overview`：`src/stratix-gateway/mcp/tools/camera.ts:89`，派发 `camera.exit-overview` 在 `:112`。
- `stratix_camera_center`：`src/stratix-gateway/mcp/tools/camera.ts:136`，派发 `camera.center` 在 `:166`；复用 core 的 `clampWorldPoint`。
- `stratix_camera_focus_unit`：`src/stratix-gateway/mcp/tools/camera.ts:190`，派发 `unit.focus` 在 `:228`；先查当前副本单位名册。
- 四件只报告命令已投递，不伪造 WorldState 中不存在的镜头位姿。
- 账本：`src/architecture/command-parity-ledger.ts:48-51`；规范：`docs/MCP-SPEC.md:3032-3190`；真实 core 事件测试：`src/stratix-gateway/mcp/__tests__/camera.test.ts`。

### 拉取结果（基线已有，本轮核对并补规范）

- `stratix_task_result`：`src/stratix-gateway/mcp/tools/task.ts:697`，读 `McpHost.taskResults.get`。
- `stratix_task_list`：`src/stratix-gateway/mcp/tools/task.ts:711`，读 `.list`，支持 view / instance / driver / cursor / limit。
- `stratix_task_wait`：`src/stratix-gateway/mcp/tools/task.ts:749`，读 `.wait`，0..60000ms 有界等待，超时不取消任务。
- 三件均为只读，已在 `DEFAULT_MCP_TOOLS` 的第 6–8 位注册；规范分别见 `docs/MCP-SPEC.md:3192`、`:3238`、`:3287`。服务层真实持久化、翻页与等待测试由 `src/app/__tests__/task-result-envelope.test.ts` 覆盖，并包含在全量 Jest 通过项中。

## GAP 清单剩余项

剩余 6 条均继续挂 `mission_1796679285548_11`：

- `unit.move` — `src/architecture/command-parity-ledger.ts:73`
- `unit.group.assign` — `src/architecture/command-parity-ledger.ts:74`
- `unit.group.recall` — `src/architecture/command-parity-ledger.ts:75`
- `unit.select` — `src/architecture/command-parity-ledger.ts:76`
- `pipeline.start` — `src/architecture/command-parity-ledger.ts:77`
- `character.appearance.update` — `src/architecture/command-parity-ledger.ts:78`

## 门禁证据（实际数字）

| 命令 | 结果 |
|---|---|
| 四组定向：`npx jest …/registry.test.ts …/mission-halt.test.ts …/task-approval.test.ts …/camera.test.ts --silent` | exit 0；**4/4 suites，43/43 tests** |
| `npm run typecheck` | exit 0；task-engine 构建成功，`tsc --noEmit` **0 错** |
| `npx jest src/architecture src/stratix-gateway --silent` | exit 0；**88/88 suites，1271/1271 tests，0 snapshots** |
| `npx jest --silent`（首轮全量） | **exit 1，不写全绿**：1 failed / 1 skipped / 655 passed suites（656 of 657 total）；1 failed / 19 skipped / **11049 passed** tests（11069 total）；1 snapshot passed |
| `npx jest src/app/__tests__/delivery-gate-service.test.ts --silent`（单跑复核） | **exit 1**：1 failed / 14 passed / 15 total；同一真实进程树用例失败 |
| `git diff --check` | exit 0，干净 |

全量与单跑失败均为 `src/app/__tests__/delivery-gate-service.test.ts:563`：`超时 kill（真实 spawn） › 超时杀整棵树：bash 的孙进程…`，期望 `alive=false`，实际 `true`。它属于 SPEC 预告的 delivery-gate 真实进程树环境性用例；本单未改 `src/app/`，也未越界修复或删除该用例。两次结果均如实保留，因此**完成判据 3 的全量 0 失败未达成，不能宣称本单全绿**。其余实现、矩阵与定向门禁结果如上。
