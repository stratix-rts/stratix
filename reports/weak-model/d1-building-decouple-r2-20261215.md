# R2 返修 D1 测试账目：恢复用例 + 逐条归因

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797347815803_26/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/d1-building-decouple-r2
```

- 任务：`task_1797347815803_26`；编组：`mission_1797347730775_35`；执行：绘岚。
- 源码基点：`eeae069530bc04fefb764c01db2cc3dd5b8b31eb`；测试基线：`6d2c7935`。
- 状态：完成。
- 结果：219 个基线测试文件全部保留，Jest 实际用例数 **3663 → 3663**；删除用例 **0**，净减 **0**。

## §二十三原文核验与归因依据

工作区及 R1 分支的 `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` 均实际止于 §十五，未含派单所指 §二十三。R1 报告也记录同一事实。因此本报告不能引用不存在的 §二十三原文，使用两条可核验依据：

- **A（派单原文）**：「D1 裁决落地：建筑静态化与任务阶段解耦。」
- **B（`src/world/objects/building-layer.ts:4-6` 对 §二十三的明确转述）**：「设施只按包配方、昼夜色板与稳定种子合成；任务相位、认领、完成、失败、取消均不进入建筑渲染。任务锚点只用于单位落位与既有选择高亮，不产生逐任务建筑或特效。」

以下每条改写均引用 A/B；没有将转述冒充评审原文。

## 首轮失败与处理

首轮 `npx jest src/world src/hud --silent --runInBand`：201 套件通过、17 失败、1 跳过；当时 245 条用例因所在套件编译失败而未执行。

- 14 个套件因旧建筑相位 API / 字段导致 TypeScript 编译失败；逐项恢复并按 A/B 改写，未恢复已删除的耦合 API。
- `building-bake-cache-key.test.ts`：规范化文本新增 `recipeSignature`，按源码事实更新断言。
- `building-composer-version.test.ts`：测试正确发现源码变化后版本常量未更新；修源码 `BUILDING_COMPOSER_VERSION`，原测试未改。
- `code-fx-production-wiring.test.ts`：建筑完成特效触点移除，router 触点 7 → 6，其余路由与零旁路断言保留。

## 删除清单及归因

**删除用例 0 条。** 被测面删除不等于删除账目：原用例全部转成静态设施的不变量、零特效或新字段形状守卫。没有使用「功能移除」作为删测试理由。

## 改写清单及逐条归因

下列名称均指 6d2c7935 的原用例；同一 `test.each` 的每个展开项都保留，展开数在对账表中按 Jest 实际数计算。

### `src/world/objects/__tests__/building-layer.test.ts`（23 → 23）

依据 B：建筑相位、完成、失败、取消不再产生建筑特效；任务锚点只供单位与选择使用。23 条逐条改写：

1. 「首次就是 failed：画红叉、出第一帧烟、共享 timer 开跑」→ 静态设施无红叉、烟雾、文字、tween、timer。
2. 「queued → failed：state 不变也重画…」→ 六层绘制次数与合成字节完全不变。
3. 「failed → queued：同 state 重画、红叉移除、烟清掉…」→ 无状态件清理、烟 timer 或假完成演出。
4. 「failed → building：红叉/烟雾退场，吊臂回归」→ 无吊臂、摆动 tween 或烟雾退场过程。
5. 「failed → done：烟雾退场，逐窗亮灯链启动…」→ 区域仍可点亮，建筑无逐窗链且字节不变。
6. 「删掉失败建筑节点…也停 timer」→ 设施消失直接销毁节点，不经过任务特效时钟。
7. 「多栋失败工地共享一个 timer…」→ 多任务按设施类型去重，重复对账不建 timer。
8. 「最后一个失败工地改回 queued…」→ 多设施保留且无 timer 清理语义。
9. 「timer 重开时 tick 归零…」→ 删除后重建按稳定设施 id 得到同字节，无 tick 相位。
10. 「地基 → 施工：吊臂绘制 + 摆动 tween…」→ queued/running/completed 全程无吊臂。
11. 「完工逐窗亮灯…」→ 完工无延时链，六扇窗统一使用环境色。
12. 「destroy 幂等；timer / tween / 延时链…」→ 保留高亮 tween、显示对象及销毁后早退的正向验证。
13. 「tick 一轮：失败节点烟雾重画…」→ 重复对账所有设施主体零触碰。
14. 「同一 id 恒定；相位落在 [0, period)…」→ 稳定种子确定性及零 `Math.random`。
15. 「失败 = 红叉 + 冒烟；取消 = 灰斜杠…」→ 两种终态建筑输出完全相同。
16. 「推进中 = 吊臂摆动；等裁决 = 吊臂停摆 + 问号」→ 两者均无吊臂、tween、问号。
17. 「排队 / 完工 不挂问号…」→ 扩展为也无完成记号与完成延时。
18. 「同为施工态的相位变化只改记号与吊臂…」→ running/awaiting 六层原语与可见性均不变。
19. 「地基 → 施工 → 隐藏只切层可见性…」→ 可见层只由包配方决定，任何相位都无隐藏态。
20. 「窗数随同 mission 任务数从 2 增至 4…」→ 任务 2 → 4 时仍固定六窗、无延时链。
21. 「任务超过工序槽时窗数封顶 6」→ 保留六窗上限，并验证任务数不再产生逐任务建筑。
22. 「当前状态视图只保留当前任务节点…」→ 当前/历史任务混排只保留去重静态设施。
23. 「下游工位从阻塞到可点亮时，实际窗光同步重画」→ `stationLit` 只留锚点，设施窗光与字节不重画。

### `src/world/__tests__/task-building.test.ts`（23 → 23）

依据 A/B，13 条改写；布局、区域点亮与 reset 其余断言原样保留：

1. 「queued → 地基；running / awaiting_approval → 施工；completed → 完工」→ 四相位均只产生锚点与无相位设施。
2. 「failed / cancelled → 仍是地基…」→ 两种终态不产生建筑标记，设施语义不变。
3. 「建筑态随任务状态流转…」→ 状态流转不改变设施 id、坐标与类型。
4. 「建筑刚完工只报一次；区域刚点亮只报一次」→ 建筑完成事件字段移除，区域一次性点亮原样保留。
5. 「地基 → 施工 = 刚被认领…」→ queued/running 保留同一锚点与设施，无认领事件。
6. 「首次对账看到施工中 → 不算刚被认领」→ 首次与重复对账均只有静态设施。
7. 「施工 → 完工不报认领…」→ 同时无认领/建筑完成事件，只保留区域点亮。
8. 「failed / cancelled → 仍是地基态…」→ 三状态混排共用去重设施，锚点无结局字段。
9. 「queued → failed…failed 标志翻真」→ 设施逐字不变，无建筑事件。
10. 「failed → queued：标志翻回 false…」→ 无假完成/假认领事件。
11. 「failed → building：重派后是真认领…」→ 建筑输出无认领事件，设施不变。
12. 「failed → completed：报一次真实完工…」→ 只触发区域点亮，重复 sync 不重放。
13. 「reset 后 nextSlot 归零…」→ 删除已不存在的 `lastStates` 内部断言，其余槽位/点亮清理断言保留。

### 合成器、配方与单位相位

- `building-composer.test.ts`（10 → 10），依据 B：
  - 「六态切换复用未变层…」→ 配方切换复用未变层。
  - 「只改窗色时墙、基座、屋顶等无关层原样复用」→ 改环境玻璃色时只重算 openings/roof，wall/base 复用。
  - 「任务数 0/1/4/8 ⇒ 窗数 min(任务数, 6)」四个展开项 → 任务数不再是输入，四组均固定六窗。
  - 「四窗色两两可辨…」→ 六窗统一环境色并做像素采样。
- `building-part-registry.test.ts`（3 → 3）：「六态语义写入登记，隐藏态为空集合」→ 可见层只由配方部件决定，空层不显示（B）。
- `building-render-pipeline.test.ts`（26 → 26），依据 B：
  - 「窗光四态在像素上两两可辨」→ 窗阵统一环境色，昼夜可辨。
  - 「施工中不画楼身与屋顶」→ 配方只含 base/openings/accessory 时不画 wall/roof。
  - 「隐藏态画布全透明」→ 请求无隐藏态/任务相位入口，同配方产物稳定。
- `phase-animation.test.ts`（6 → 6），依据 A/B：
  - 「相位 → 建筑侧三态 / 记号 / 冒烟」→ `PhaseSpec` 不含这些字段。
  - 「六相位的建筑记号互不混淆」→ 失败/取消改由单位姿态与叠加件区分。
  - 「六相位的（行, 叠加件, 建筑态, 记号）组合互不相同」→ 组合只含单位行/叠加件，断言实际五组组合（queued/running 与 completed 在单位表现上本就有同形项）。

### 终态、窗光与视觉状态

- `task-building-terminal-split.test.ts`（6 → 6），依据 B：
  - 「failed ⇒ 只有 failed 位翻真」→ failed 锚点保留但无 failed 建筑位。
  - 「cancelled ⇒ 只有 cancelled 位翻真」→ cancelled 锚点保留但无 cancelled 建筑位。
  - 「非终态 ⇒ 两个位都是 false」→ 六相位共用同一套无相位建筑字段。
  - 「MapBoard.sync：建筑的两个位各自如实反映相位」→ 失败/取消/运行混排只产生一栋去重设施。
  - 「窗光四态仍分得清失败与取消」→ 四相位均无建筑窗光字段。
  - 「任务域终态语义没被动过…」→ core 的不可批准/不可重启断言原样保留，末尾建筑三态断言改为无状态字段。
- `task-building-visual-state.test.ts`（7 → 7），依据 A：queued/running/awaiting_approval/completed/failed/cancelled 六个展开项逐一改为无 `visualState` 的同一静态设施；「MapBoard…不为 hidden 编造任务状态」→ 历史/当前任务混排仍去重。
- `window-light.test.ts`（6 → 6），依据 B：
  - 「推进 / 待批 → 琥珀」→ 推进/待批共用静态设施，无 progress 字段。
  - 「完成 → 翠绿；失败 → 绯红；取消 → 灰」→ 三终态无对应建筑窗光。
  - 「失败与取消分得开…」→ 建筑侧不再用布尔位/窗色区分，设施身份不变。
  - 「每栋建筑都带自己的窗光四态」→ 锚点与设施均无 `windowLight`。
  - 「状态跳变时窗光跟着跳」→ 状态跳变时设施与工位几何不跳，区域点亮仍正确。
  - core 四色词表用例原样保留，语义未改。

### 回放、小地图与场景接线

- `pose-projection.test.ts`（40 → 40）：「worldAt：整图快照给出在场角色与建筑相位」→ 快照给出去重静态设施，相位只属于单位，完工前后设施逐字不变（A/B）。其余 39 条保留。
- `projection-replay-consistency.test.ts`（27 → 27）：原建筑三档优先级表 18 个展开项（六相位 × 零事件/不相干事件/完工事件）→ 同 18 组历史输入下设施均无 phase/phaseSource/state 且跨调用 deep-equal（A/B）；角色三档优先级与其余 9 条保留。
- `minimap.test.ts`（41 → 41）：「任务建筑：四态着色」→ 设施统一装饰色；「场景对账产物…进入 setScene」→ 组合根读取 `geometry.facilities`，其余发布/失效断言不变（B）。
- `battlefield-scene-reset.test.ts`（6 → 6）：A→B 零残留用例移除不存在的 `lastStates` 内部断言；共享板读口用例由 `geometry.buildings` 改为 `geometry.facilities`，其余 reset 行为不变（B）。
- `code-fx-production-wiring.test.ts`（9 → 9）：「所有特效触点都走 router」由 7 改 6；移除的是建筑完成触点，其余六触点与唯一直播 sheet 口断言保留（B）。
- `building-bake-cache-key.test.ts`（7 → 7）：规范化文本断言加入 `recipeSignature=`，与包配方参与缓存身份的新增事实一致（B）。

### 只适配夹具 / 只修源码

- `camera-overview.test.ts`（21 → 21）：仅删除 `MapBuilding` 测试夹具中的旧相位字段，21 条测试名称与断言原样保留。
- `building-composer-version.test.ts`（2 → 2）：测试完全未改。修复 `src/world/appearance/building-composer-version.ts`，版本哈希 `c6208f72 → 20733341`，让原缓存失效守卫恢复通过。
- `helpers/building-sample-writer.ts`：样例请求移除旧 state/windowLights/litWindows/ownLight 字段，文件名改为 static-day/static-night；不涉及测试用例数。
- 同步清理 `building-composer.ts`、`building-part-registry.ts`、`building-render-pipeline.ts`、`task-building.ts`、`pose-projection.ts`、`building-bake-cache-key.ts` 中仍描述旧三态、烟、吊臂与任务窗光的注释，无额外行为改动。

## 用例数对账

口径：Jest 实际执行清单，包含 `test.each` 展开项与 skipped 项。首轮 3418 是 17 个失败套件导致的实际执行数，不是基线源码总账；恢复编译后基线与交付均为 3663。

| 文件 | 基线数 → 交付数 | 差值 |
|---|---:|---:|
| src/hud/__tests__/agent-catalog.test.ts | 51 → 51 | 0 |
| src/hud/__tests__/agent-panel-pipeline.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/agent-panel.test.ts | 57 → 57 | 0 |
| src/hud/__tests__/appearance-unlock-catalog.test.ts | 15 → 15 | 0 |
| src/hud/__tests__/approval-tray-catalog.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/battle-report.test.ts | 3 → 3 | 0 |
| src/hud/__tests__/battle-reserve-band.test.ts | 7 → 7 | 0 |
| src/hud/__tests__/battlefield-approval-tray.e2e.test.ts | 3 → 3 | 0 |
| src/hud/__tests__/battlefield-approval-tray.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/battlefield-dispatch-dialog.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/battlefield-task-dialog.cooldown.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/bus-adapter.test.ts | 9 → 9 | 0 |
| src/hud/__tests__/character-appearance-edit.test.ts | 11 → 11 | 0 |
| src/hud/__tests__/character-capabilities.test.ts | 19 → 19 | 0 |
| src/hud/__tests__/character-chat-drawer.test.ts | 68 → 68 | 0 |
| src/hud/__tests__/character-creation-regression-wizard.test.ts | 15 → 15 | 0 |
| src/hud/__tests__/character-editor-tabs.test.ts | 12 → 12 | 0 |
| src/hud/__tests__/character-growth-tab.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/character-screen.test.ts | 34 → 34 | 0 |
| src/hud/__tests__/click-health.test.ts | 40 → 40 | 0 |
| src/hud/__tests__/command-catalog.test.ts | 29 → 29 | 0 |
| src/hud/__tests__/command-line.test.ts | 29 → 29 | 0 |
| src/hud/__tests__/command-palette.test.ts | 21 → 21 | 0 |
| src/hud/__tests__/command-panel-copilot.test.ts | 47 → 47 | 0 |
| src/hud/__tests__/command-panel.test.ts | 27 → 27 | 0 |
| src/hud/__tests__/control-island.test.ts | 15 → 15 | 0 |
| src/hud/__tests__/copilot-toolbar-model.test.ts | 44 → 44 | 0 |
| src/hud/__tests__/current-task-projection.test.ts | 22 → 22 | 0 |
| src/hud/__tests__/day-replay.test.ts | 29 → 29 | 0 |
| src/hud/__tests__/demo-playback.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/demo-task-replay.test.ts | 12 → 12 | 0 |
| src/hud/__tests__/director-toggle.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/empty-state.test.ts | 5 → 5 | 0 |
| src/hud/__tests__/error-glow.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/focus-fire-cooldown.test.ts | 11 → 11 | 0 |
| src/hud/__tests__/gateway-banner.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/growth-catalog.test.ts | 13 → 13 | 0 |
| src/hud/__tests__/growth-chart.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/hud-layout.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/icon-system.test.ts | 15 → 15 | 0 |
| src/hud/__tests__/immersive-layer.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/interaction-matrix.test.ts | 19 → 19 | 0 |
| src/hud/__tests__/interaction-occlusion.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/lobby-panel.test.ts | 16 → 16 | 0 |
| src/hud/__tests__/log-catalog.test.ts | 28 → 28 | 0 |
| src/hud/__tests__/log-drawer.test.ts | 24 → 24 | 0 |
| src/hud/__tests__/main-screen-narrow-rail-height.test.ts | 4 → 4 | 0 |
| src/hud/__tests__/main-screen-world-sync-status.test.ts | 14 → 14 | 0 |
| src/hud/__tests__/main-screen.test.ts | 81 → 81 | 0 |
| src/hud/__tests__/markdown.test.ts | 20 → 20 | 0 |
| src/hud/__tests__/marquee.test.ts | 41 → 41 | 0 |
| src/hud/__tests__/milestone.test.ts | 11 → 11 | 0 |
| src/hud/__tests__/minimap.test.ts | 41 → 41 | 0 |
| src/hud/__tests__/mission-confirm.test.ts | 19 → 19 | 0 |
| src/hud/__tests__/mission-detail.test.ts | 13 → 13 | 0 |
| src/hud/__tests__/mode-strip.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/motion-signature.test.ts | 17 → 17 | 0 |
| src/hud/__tests__/motion-token-guard.test.ts | 3 → 3 | 0 |
| src/hud/__tests__/narrow-panel-collapse.test.ts | 9 → 9 | 0 |
| src/hud/__tests__/needs-you-catalog.test.ts | 37 → 37 | 0 |
| src/hud/__tests__/needs-you-inbox.test.ts | 55 → 55 | 0 |
| src/hud/__tests__/needs-you-mount.test.ts | 13 → 13 | 0 |
| src/hud/__tests__/new-task-dialog.test.ts | 24 → 24 | 0 |
| src/hud/__tests__/onboarding-appearance.test.ts | 17 → 17 | 0 |
| src/hud/__tests__/onboarding-custom-agent.test.ts | 11 → 11 | 0 |
| src/hud/__tests__/onboarding-screen.test.ts | 55 → 55 | 0 |
| src/hud/__tests__/onboarding-tour-backend.test.ts | 19 → 19 | 0 |
| src/hud/__tests__/onboarding-tour-narrow-geometry.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/onboarding-tour.test.ts | 10 → 10 | 0 |
| src/hud/__tests__/onboarding-wizard-state.test.ts | 13 → 13 | 0 |
| src/hud/__tests__/pipeline-catalog.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/pixel-icon-set.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/project-drawer-catalog.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/project-drawer-polish.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/project-drawer.test.ts | 29 → 29 | 0 |
| src/hud/__tests__/prompt-composer.test.ts | 17 → 17 | 0 |
| src/hud/__tests__/replay-clock.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/scan-band.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/session-catalog-rows.test.ts | 5 → 5 | 0 |
| src/hud/__tests__/session-panel-drawer-layer.test.ts | 4 → 4 | 0 |
| src/hud/__tests__/session-panel-reading-column.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/session-panel.test.ts | 44 → 44 | 0 |
| src/hud/__tests__/settings-screen.test.ts | 59 → 59 | 0 |
| src/hud/__tests__/sfx-service.test.ts | 22 → 22 | 0 |
| src/hud/__tests__/shortcut-catalog.test.ts | 16 → 16 | 0 |
| src/hud/__tests__/shortcut-help.test.ts | 11 → 11 | 0 |
| src/hud/__tests__/shortcut-manager.test.ts | 23 → 23 | 0 |
| src/hud/__tests__/shortcut-matrix.test.ts | 30 → 30 | 0 |
| src/hud/__tests__/skin-switch.test.ts | 8 → 8 | 0 |
| src/hud/__tests__/sound-engine.test.ts | 40 → 40 | 0 |
| src/hud/__tests__/sound-id-contract.test.ts | 7 → 7 | 0 |
| src/hud/__tests__/sound-sync.test.ts | 3 → 3 | 0 |
| src/hud/__tests__/state-view-current-only.test.ts | 2 → 2 | 0 |
| src/hud/__tests__/status-screen.test.ts | 36 → 36 | 0 |
| src/hud/__tests__/strat-button-aria-expanded.test.ts | 4 → 4 | 0 |
| src/hud/__tests__/task-assign-catalog.test.ts | 17 → 17 | 0 |
| src/hud/__tests__/task-board-catalog-backlog.test.ts | 36 → 36 | 0 |
| src/hud/__tests__/task-board-real-data.test.ts | 1 → 1 | 0 |
| src/hud/__tests__/task-board.test.ts | 44 → 44 | 0 |
| src/hud/__tests__/task-output-catalog.test.ts | 29 → 29 | 0 |
| src/hud/__tests__/task-output-panel.test.ts | 20 → 20 | 0 |
| src/hud/__tests__/team-onboarding.test.ts | 20 → 20 | 0 |
| src/hud/__tests__/toast-host.test.ts | 5 → 5 | 0 |
| src/hud/__tests__/topbar-capsule-anchor.test.ts | 3 → 3 | 0 |
| src/hud/__tests__/topbar-task-shrink.test.ts | 6 → 6 | 0 |
| src/hud/__tests__/v34-feature-matrix.test.ts | 32 → 32 | 0 |
| src/hud/components/demo-mode/battle-report.test.ts | 4 → 4 | 0 |
| src/hud/components/reading-column/__tests__/reading-column.test.ts | 15 → 15 | 0 |
| src/hud/components/rts-focus-search/rts-focus-search.test.ts | 8 → 8 | 0 |
| src/hud/layers/__tests__/info-layer.test.ts | 12 → 12 | 0 |
| src/hud/layers/__tests__/layer-switch.test.ts | 7 → 7 | 0 |
| src/hud/layers/__tests__/occlusion.test.ts | 18 → 18 | 0 |
| src/hud/theme/__tests__/demo-mode.test.ts | 13 → 13 | 0 |
| src/hud/theme/__tests__/demo-readonly.test.ts | 3 → 3 | 0 |
| src/hud/theme/__tests__/fx-palette-reader.test.ts | 5 → 5 | 0 |
| src/hud/theme/__tests__/layer-tokens.test.ts | 9 → 9 | 0 |
| src/hud/theme/__tests__/pixel-font.test.ts | 6 → 6 | 0 |
| src/hud/theme/__tests__/skin-tokens.test.ts | 43 → 43 | 0 |
| src/hud/theme/__tests__/surface-tokens.test.ts | 36 → 36 | 0 |
| src/hud/theme/__tests__/theme-controller.test.ts | 14 → 14 | 0 |
| src/hud/theme/__tests__/visual-tokens.test.ts | 5 → 5 | 0 |
| src/world/__tests__/ambience-layout.test.ts | 11 → 11 | 0 |
| src/world/__tests__/battlefield-initial-camera.test.ts | 29 → 29 | 0 |
| src/world/__tests__/battlefield-scene-reset.test.ts | 6 → 6 | 0 |
| src/world/__tests__/battlefield-state-refresh.test.ts | 13 → 13 | 0 |
| src/world/__tests__/bus-adapter.test.ts | 60 → 60 | 0 |
| src/world/__tests__/camera-nav.test.ts | 17 → 17 | 0 |
| src/world/__tests__/camera-overview.test.ts | 21 → 21 | 0 |
| src/world/__tests__/camera-shake.test.ts | 3 → 3 | 0 |
| src/world/__tests__/camera.test.ts | 29 → 29 | 0 |
| src/world/__tests__/click-semantics.test.ts | 6 → 6 | 0 |
| src/world/__tests__/code-fx-production-wiring.test.ts | 9 → 9 | 0 |
| src/world/__tests__/director-frame.test.ts | 8 → 8 | 0 |
| src/world/__tests__/director.test.ts | 19 → 19 | 0 |
| src/world/__tests__/exp-gain-flow.e2e.test.ts | 1 → 1 | 0 |
| src/world/__tests__/focus-link.test.ts | 16 → 16 | 0 |
| src/world/__tests__/focus-unit-wiring.test.ts | 4 → 4 | 0 |
| src/world/__tests__/ground-layout.test.ts | 4 → 4 | 0 |
| src/world/__tests__/info-layer.test.ts | 5 → 5 | 0 |
| src/world/__tests__/input-focus.test.ts | 5 → 5 | 0 |
| src/world/__tests__/instance-ceremony.test.ts | 13 → 13 | 0 |
| src/world/__tests__/interaction-fx.test.ts | 18 → 18 | 0 |
| src/world/__tests__/interaction-matrix.test.ts | 39 → 39 | 0 |
| src/world/__tests__/keyboard-priority.test.ts | 8 → 8 | 0 |
| src/world/__tests__/lobby-scene.test.ts | 6 → 6 | 0 |
| src/world/__tests__/motion.test.ts | 4 → 4 | 0 |
| src/world/__tests__/personality-cue.test.ts | 20 → 20 | 0 |
| src/world/__tests__/personality-index.test.ts | 17 → 17 | 0 |
| src/world/__tests__/personality-wiring.test.ts | 26 → 26 | 0 |
| src/world/__tests__/pixel-constitution.test.ts | 10 → 10 | 0 |
| src/world/__tests__/progression-unlocks.test.ts | 2 → 2 | 0 |
| src/world/__tests__/project-overview-wiring.test.ts | 4 → 4 | 0 |
| src/world/__tests__/replay-board.test.ts | 14 → 14 | 0 |
| src/world/__tests__/replay-playback-control.test.ts | 9 → 9 | 0 |
| src/world/__tests__/scene-switch.test.ts | 5 → 5 | 0 |
| src/world/__tests__/spawn-camera-alignment.test.ts | 13 → 13 | 0 |
| src/world/__tests__/speech-bubble.test.ts | 28 → 28 | 0 |
| src/world/__tests__/speech-trigger.test.ts | 12 → 12 | 0 |
| src/world/__tests__/speech-wiring.test.ts | 7 → 7 | 0 |
| src/world/__tests__/task-building-layout-bounds.test.ts | 7 → 7 | 0 |
| src/world/__tests__/task-building-layout-plan.test.ts | 4 → 4 | 0 |
| src/world/__tests__/task-building.test.ts | 23 → 23 | 0 |
| src/world/__tests__/task-fx.test.ts | 36 → 36 | 0 |
| src/world/__tests__/task-queued-badge.test.ts | 24 → 24 | 0 |
| src/world/__tests__/task-speech-snapshot-wiring.test.ts | 17 → 17 | 0 |
| src/world/__tests__/time-mode.test.ts | 14 → 14 | 0 |
| src/world/__tests__/unit-color.test.ts | 6 → 6 | 0 |
| src/world/__tests__/unit-entrance.test.ts | 11 → 11 | 0 |
| src/world/__tests__/unit-position-seed.test.ts | 7 → 7 | 0 |
| src/world/__tests__/unit-presence.test.ts | 19 → 19 | 0 |
| src/world/__tests__/unit-registry.test.ts | 25 → 25 | 0 |
| src/world/__tests__/unit-sprite-sheet.test.ts | 14 → 14 | 0 |
| src/world/__tests__/unit-task-position-wiring.test.ts | 1 → 1 | 0 |
| src/world/__tests__/v34-feature-matrix.test.ts | 8 → 8 | 0 |
| src/world/__tests__/visual-spec.test.ts | 3 → 3 | 0 |
| src/world/appearance/__tests__/appearance-randomizer.test.ts | 22 → 22 | 0 |
| src/world/appearance/__tests__/bake-cache-key.test.ts | 9 → 9 | 0 |
| src/world/appearance/__tests__/brand-presets.test.ts | 62 → 62 | 0 |
| src/world/appearance/__tests__/building-bake-cache-key.test.ts | 7 → 7 | 0 |
| src/world/appearance/__tests__/building-composer-version.test.ts | 2 → 2 | 0 |
| src/world/appearance/__tests__/building-composer.test.ts | 10 → 10 | 0 |
| src/world/appearance/__tests__/building-part-registry.test.ts | 3 → 3 | 0 |
| src/world/appearance/__tests__/building-recipe-schema.test.ts | 14 → 14 | 0 |
| src/world/appearance/__tests__/building-render-pipeline.test.ts | 26 → 26 | 0 |
| src/world/appearance/__tests__/character-bake-fixture.test.ts | 14 → 14 | 0 |
| src/world/appearance/__tests__/character-composer.test.ts | 12 → 12 | 0 |
| src/world/appearance/__tests__/character-look.test.ts | 12 → 12 | 0 |
| src/world/appearance/__tests__/code-fx-policy.test.ts | 16 → 16 | 0 |
| src/world/appearance/__tests__/code-fx-routing.test.ts | 8 → 8 | 0 |
| src/world/appearance/__tests__/composer-version.test.ts | 3 → 3 | 0 |
| src/world/appearance/__tests__/fx-atlas.test.ts | 9 → 9 | 0 |
| src/world/appearance/__tests__/fx-palette.test.ts | 6 → 6 | 0 |
| src/world/appearance/__tests__/fx-variants.test.ts | 12 → 12 | 0 |
| src/world/appearance/__tests__/lpc-node-canvas.test.ts | 7 → 7 | 0 |
| src/world/appearance/__tests__/lpc-real-assets.test.ts | 6 → 6 | 0 |
| src/world/appearance/__tests__/part-registry.test.ts | 22 → 22 | 0 |
| src/world/appearance/__tests__/personality-gesture.test.ts | 26 → 26 | 0 |
| src/world/appearance/__tests__/phase-animation.test.ts | 6 → 6 | 0 |
| src/world/appearance/__tests__/spritesheet-path.test.ts | 6 → 6 | 0 |
| src/world/appearance/__tests__/task-animation.test.ts | 16 → 16 | 0 |
| src/world/appearance/__tests__/unit-animation.test.ts | 33 → 33 | 0 |
| src/world/camera/__tests__/project-overview-layout.test.ts | 9 → 9 | 0 |
| src/world/camera/__tests__/project-overview-marker.test.ts | 34 → 34 | 0 |
| src/world/objects/__tests__/building-layer.test.ts | 23 → 23 | 0 |
| src/world/objects/__tests__/code-fx-layer.test.ts | 7 → 7 | 0 |
| src/world/objects/__tests__/dependency-flow-layer.test.ts | 23 → 23 | 0 |
| src/world/objects/__tests__/dependency-flow.test.ts | 28 → 28 | 0 |
| src/world/objects/__tests__/fx-router.test.ts | 7 → 7 | 0 |
| src/world/objects/__tests__/pose-projection.test.ts | 40 → 40 | 0 |
| src/world/objects/__tests__/project-overview-layer.test.ts | 37 → 37 | 0 |
| src/world/objects/__tests__/projection-replay-consistency.test.ts | 27 → 27 | 0 |
| src/world/objects/__tests__/replay-pose.test.ts | 4 → 4 | 0 |
| src/world/objects/__tests__/replay-priority.test.ts | 19 → 19 | 0 |
| src/world/objects/__tests__/sprite-fx-touchpoints.test.ts | 21 → 21 | 0 |
| src/world/objects/__tests__/task-building-terminal-split.test.ts | 6 → 6 | 0 |
| src/world/objects/__tests__/task-building-visual-state.test.ts | 7 → 7 | 0 |
| src/world/objects/__tests__/timeline-replay.test.ts | 13 → 13 | 0 |
| src/world/objects/__tests__/unit-frame-runner.test.ts | 13 → 13 | 0 |
| src/world/objects/__tests__/window-light.test.ts | 6 → 6 | 0 |
| **合计（219 文件）** | **3663 → 3663** | **0** |

## 验收与边界

- `npm run typecheck`：通过，0 错误。
- `npx jest src/world src/hud --silent`：通过；**218 suites passed / 1 skipped，3657 tests passed / 6 skipped / 0 failed，snapshots 0**。
- 全量 Jest 与界面 A/B 拼图按派单由父会话执行。
- 改动范围只含 `src/world/**`、`src/hud/**`、`reports/weak-model/`；未改 `src/core`、persistence、packages、gateway 或仓库外路径。
- 未 push、未开 PR、未 merge、未写主检出。
