# 战场派单手势 F3 R2：返修与交付报告

## 开工核对

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797318461179_25/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797318461179_25
```

- 任务：task_1797318461179_25 / mission_1797318248579_104。
- 自报模型：Kimi（绘岚）。
- 上轮越界返修：1 次。上轮 task_1797316977138_22 因修改 `src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts` 触发 `write_scope_violation`；R2 只在 main-entry 的战场对话框装配/卸载段并行挂载派单框，未改上轮越界文件。
- 一次通过情况：R2 的定向测试、两组 typecheck 与指定 Jest 验收命令均首次执行通过；未删测试、未 skip、未放宽断言。

## 权威口径与实现边界

- `docs/UBIQUITOUS-LANGUAGE.md:23-38`：world 向 core 发 WorldEvent，HUD 向 core 发 HudCommand；打开派单框属于纯 UI 动作，不新增 core 选中态。
- `reports/design/task-214/concepts/PLAY-LAYER.md:29-47`：动作合法性归 core；A1 第 3 行要求单选中右键空地打开派单框，反馈为目标点涟漪与信号弹。
- `reports/design/task-214/concepts/PLAY-LAYER.md:214-220`：G1 明确战场派单复用既有 `task.assign`，零 core 改动。
- `src/core/runtime.ts:955-982`：`task.assign` 已透传承接人、prompt、预算等既有字段，本单只读参考。
- `src/core/store.ts:292-318` 与 `src/core/bus.ts:34-51`：底层分别使用 `Set` 与 mitt 管理监听，天然支持多订阅者与独立退订；因此直接共用 adapter.subscribe，不增加扇出适配。

## 交付内容

1. `src/world/scenes/BattlefieldScene.ts`：右键短按空地时，单选中发 `stratix:battlefield-dispatch-open` 纯 UI 事件，不发 `unit.move`；无选中保持无操作，多选编队保持原移动路径。派单提交事件只播双重涟漪、信号弹与既有 command 音效，场景关闭时撤监听。
2. `src/hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts`：独立派单薄壳，含 prompt 文本域、推荐承接人、真实推荐理由与预算三档；默认选中推荐首位和标准预算。occlusion 独立 id 为 `battlefield-dispatch-dialog`，支持 ESC 与点遮罩关闭。
3. `src/app/main/main-entry.ts`：仅在战场对话框装配/卸载段及对应 import 接线，派单框与既有战场对话框使用同形 deps 并行挂载、成对卸载。
4. 命令主体复用 `buildTaskAssignCommand(characterId, prompt, targetCharacterId)`，仅展开既有 `timeoutMs / maxOutputEvents` 预算字段；HUD 不判断任务相位或其他业务合法性，不写成功文案，Notice 仍是成败真相。
5. queued 任务、地基与 task-board 卡片继续使用既有 WorldState 投影；未新增投影代码。

## 预算口径核对

票面所称 new-task-dialog「现有预算三档」在当前基线不存在：`src/hud/components/new-task-dialog/new-task-dialog.ts:433-491` 是四个动作选项，`:570-584` 的派发只传角色与 prompt。为不改既有行为，本单新增 `dispatch-budget.ts` 纯预设模块，只映射既有任务字段：轻量 5 分钟 / 2,500 事件，标准 10 分钟 / 10,000 事件，充裕 20 分钟 / 40,000 事件；标准档来自 `src/core/types.ts:176-182` 的既有默认量。

## 测试覆盖

- 交互矩阵：单选中右键空地开派单框且不发 unit.move；框选多选右键仍发 unit.move；无选中无操作；右键拖拽、卡住单位集火保持既有断言。
- 命令同源：spy 断言提交调用 `buildTaskAssignCommand`，并核对 trim、手动承接人与预算载荷。
- 派单薄壳：推荐首位、理由、预算三档、空 prompt 本地拒绝、候选人状态更新、ESC/遮罩、独立 occlusion、卸载清理。
- 装配冒烟：main-entry 并行挂载与成对卸载；重复挂载产生两个独立监听，逐个卸载后监听清零。
- 真实 core 闭环：真实 BattlefieldScene 开框事件 → 派单薄壳提交 → `createCoreRuntime` → WorldState.tasks 新增一条 queued 任务，承接角色与标准预算正确。
- new-task-dialog 既有测试随指定 HUD 全套测试通过。

## 验收输出

```text
$ npm run -s typecheck && npm run -s typecheck:tests
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797318461179_25/worktree/packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797318461179_25/worktree/packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
```

两条命令退出码均为 0，manifest 指纹一致，git 状态无 packages 改动。

```text
$ npx jest src/world/__tests__/interaction-matrix.test.ts src/hud/__tests__ --silent=false 2>&1 | tail -15
  ✓ 提交走 buildTaskAssignCommand 同源构造，手动承接人与充裕预算进入 task.assign (8 ms)
  ✓ 空 prompt 本地拒绝：不发命令、不假装成功，派单框保持打开 (5 ms)
  ✓ 没有候选承接人时提交禁用；状态广播出现候选人后默认选中首位 (4 ms)
  ✓ ESC 与点遮罩均可关闭，occlusion 登记同步出栈 (5 ms)
  ✓ 卸载撤订阅与开框监听，后续 DOM 事件不会重开派单框 (6 ms)
  ✓ 重复挂载各自订阅，成对卸载后监听清零 (10 ms)
  ✓ main-entry 战场对话框装配段并行挂载派单框，卸载段成对回收 (2 ms)
  ✓ 真实 core 闭环：派单框提交后 WorldState.tasks 新增 queued 任务与预算 (8 ms)

A worker process has failed to exit gracefully and has been force exited. This is likely caused by tests leaking due to improper teardown. Try running with --detectOpenHandles to find leaks. Active timers can also cause this, ensure that .unref() was called on them.
Test Suites: 107 passed, 107 total
Tests:       2071 passed, 2071 total
Snapshots:   0 total
Time:        57.621 s
Ran all test suites matching /src\/world\/__tests__/interaction-matrix.test.ts|src\/hud\/__tests__/i.
```

定向测试另跑 4 套、82 条，全绿。`git diff --check` 通过。最终写范围只含合同允许路径；未改 `src/hud/components/battlefield-task-dialog/**`、`src/core/**`、`packages/**`，未 push、未合并。
