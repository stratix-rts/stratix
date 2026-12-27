# D1 建筑解耦 R3 返修：三套件迁移到解耦后 API

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797349532932_39/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/d1-building-decouple-r3
```

- 任务：`task_1797349532932_39`；编组：`mission_1797349509884_60`；执行：绘岚。
- 基点：R2 head `0f6b3dac`。
- 结果：三个基线遗留 TS2339 套件全部迁移并通过；合同 Jest 与 typecheck 均为 0 失败。

## 契约核验

- `src/world/objects/task-building.ts:111-124`：`MapBuilding` 是任务工位锚点，`id` 仍是任务 id，保留 `dependsOn` 与 `stationLit`，不含任务相位。
- `src/world/objects/task-building.ts:126-147`：`MapFacility` 是去重静态设施；`MapSyncResult` 分别给出任务工位锚点与静态设施。
- `src/world/objects/task-building.ts:104-109`：`stationLit` 由真实上游任务是否存在且 `completed` 决定。
- `src/world/objects/pose-projection.ts:91-117`：`BuildingPose` 是静态设施投影，只有设施 id、坐标、类型与版本字段；任务相位属于 `units` 中的角色投影。
- `src/world/objects/pose-projection.ts:428-452`：`worldAt` 按区域 × 设施类型去重，设施 id 不再是任务 id。

## 首轮复现

执行票面指定的三套件 Jest：3 个套件均编译失败、0 条用例执行，共 7 个 TS2339：

- `remote-seam-task-buildings.test.ts`：`MapBuilding.state` 两处、`MapBuilding.failed` 一处。
- `remote-scene-state-replay.test.ts`：`MapBuilding.state` 两处、`MapBuilding.failed` 一处。
- `task-214-closed-loop.test.ts`：`BuildingPose.stationLit` 一处。

## 逐条归因

### 1. `remote-seam-task-buildings.test.ts`

- 旧：`buildings.filter(building => building.state === 'done')` 计数 3。
  新：从 7 个任务工位锚点取任务 id 集，在桥实际转发的 `forwardedTasks` 中筛选已投影且 `status === 'completed'` 的任务，仍计数 3。
  等价依据：`MapBuilding.id = CharacterTask.id`；锚点总数与转发任务总数均先断言为 7。完成相位的权威字段仍是 `CharacterTask.status`，id 连接同时钉住「完成任务确实进入 MapBoard」。
- 旧：`state === 'foundation' && building.failed` 计数 4。
  新：同一任务 id 集连接 `forwardedTasks`，筛选已投影且 `status === 'failed'` 的任务，仍计数 4。
  等价依据：失败相位同样由 `CharacterTask.status` 表达；锚点不携带失败视觉字段，业务计数没有丢失。

### 2. `remote-scene-state-replay.test.ts`

- 旧：`building.state === 'done'` 计数 3。
  新：重放后 `tasks` 与 7 个任务工位锚点的 id 集求交，筛选 `status === 'completed'`，仍计数 3。
  等价依据：同一重放快照同时喂给断言与真实 `MapBoard.sync`，因此钉住的是重放链产物，不是另造夹具。
- 旧：`building.state === 'foundation' && building.failed` 计数 4。
  新：同一 id 集连接后筛选 `status === 'failed'`，仍计数 4。
  等价依据：3 完成 + 4 失败覆盖全部 7 个已投影终态任务，原有终态分布与重放完整性断言强度保持不变。

### 3. `task-214-closed-loop.test.ts`

- 旧：按任务 id 在 `worldAt().buildings` 中查找 `research` / `build`，并断言 `BuildingPose.phase`、`windowLight`。
  新：按 `facilityType` 查找去重后的 `library` / `workshop` 静态设施，断言设施类型、无 `phase` / `windowLight` / `stationLit` 字段，并断言完成前后静态设施逐字段相等。
  理由：`worldAt` 已输出静态设施而非逐任务建筑，任务相位窗色在该类型上没有等价投影口；新断言改钉解耦后的设施身份与跨相位不变量。
- 旧：`researchBefore` 建筑上的 `awaiting_approval`、`researchAfter` 建筑上的 `completed`。
  新：分别断言 `ch_research` 单位投影的 `phase: 'awaiting_approval'` / `phase: 'completed'`，保留对应 `posture`；待批位置改为直接对照 `research` 任务工位锚点坐标。
  等价依据：`worldAt().units` 是解耦后任务相位的实际投影口，单位位置仍由任务工位锚点决定。
- 旧：`buildBefore.stationLit === false`。
  新：在初始两条 running 任务经真实 `MapBoard.sync` 得到的 `build` 任务工位锚点上断言 `stationLit: false`，并保留 `facilityType: 'workshop'`。
  等价依据：上游 `research` 尚未 completed，依赖未满足，下游工位不亮。
- 旧：`buildAfter.stationLit === true`（错误地读 `BuildingPose`）。
  新：将 `research` 投影为 `completed`、`endedAt = BASE + 700` 后重新执行真实 `MapBoard.sync`，在下游 `build` 的 `MapBuilding.stationLit` 上断言 `true`。
  等价依据：完成时点与原回放完成事件一致，`dependsOn: ['research']` 不变；`taskStationLit` 在所有上游 completed 后点亮下游工位。
- 用例名由「窗色/工位」更新为「静态设施/工位」。文件原有 2 条用例全部保留，未新增 skip，批准计数、DAO 往返、版本回退与逐字节一致性断言均保留。

## 验证

- `npx jest src/app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts src/app/__tests__/remote-scene-state-replay.test.ts src/app/__tests__/task-214-closed-loop.test.ts`
  - 通过：3 suites / 18 tests，0 failed。
- `npm run typecheck`
  - 通过：0 错误。
- `npx jest src/world src/app --silent`
  - 最终顺序复跑通过：360 suites passed / 1 skipped；4762 tests passed / 6 skipped / 0 failed；snapshots 0。
  - 首次与 typecheck 并行执行时，`gateway-boot-health-sequence.test.ts` 的子进程遇到一次 `@stratix-rts/task-engine` 瞬时 `MODULE_NOT_FOUND`；该套件单独复跑 3/3 通过，构建完成后的上述合同命令顺序复跑全绿。
- `git diff --check`：通过。

## 边界

改动仅含票面指定的三个测试文件与本战报。R2 恢复用例与 cache fix 未回退；未改 `src/core`、`packages` 或其他生产源码，未 push、未 merge、未写主检出。
