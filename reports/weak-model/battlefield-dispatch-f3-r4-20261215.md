# 战场派单手势 F3 R4：LAW-1 测试返修报告

## 开工核对

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797322398086_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797322398086_4
```

- 任务：task_1797322398086_4 / mission_1797322370201_12。
- 执行：绘岚（Kimi）。初始 `git status --short` 无输出。
- HEAD 为 `bb5a3ac0 chore(stratix): WIP task_1797318461179_25`；`git merge-base --is-ancestor stratix/task_1797318461179_25 HEAD` 退出码为 0，确认 R2 实现已在当前血统中。

## 改动说明

1. `src/hud/__tests__/battlefield-dispatch-dialog.test.ts`
   - 删除 `BattlefieldScene` import、两处 `new BattlefieldScene()` 及只为场景桩服务的 Phaser mock。
   - 新增 `emitOpenRequest`，以生产事件名和 `{ unitId, x, y }` 载荷向 `window` 发出同形状 `CustomEvent`（当前文件 `:102-104`）。
   - 开框用例改由该事件驱动，仍断言派单框打开、选中单位与 `(432, 288)` 坐标入票面（`:116-124`）。
   - 提交用例也从开框事件进入，保留 `buildTaskAssignCommand('c1', prompt, 'c2')` 同源 spy，以及 `task.assign` 的 trim 后 prompt、手动承接人 `c2`、充裕预算 `1_200_000 ms / 40_000 events` 断言（`:149-172`）。
   - 真实 core 闭环改由同形状事件开框，仍断言 `WorldState.tasks` 新增 queued 任务及标准预算（`:271-302`）。
2. `src/world/__tests__/interaction-matrix.test.ts`：无需补钉、未改动。R2 已有 `P4×O2` 用例在 `:463-474` 驱动真实场景输入分流，断言单选中右键 `(400, 400)` 空地调用 `openDispatchDialog({ x: 400, y: 400 })`，且 `unitMove`、移动气泡和 `commandFlow` 均未调用。
3. 未删测试、未 skip、未放宽断言；未改 R2 组件、装配、场景、架构法或豁免账本。

## 契约姿势考据

- LAW-1 的权威定义是 HUD 与 world 互不 import，见 `src/architecture/law-scanner.ts:6`、`:322-359`；本单直接移除跨层 import，没有新增豁免。
- `docs/UBIQUITOUS-LANGUAGE.md:23-38` 规定 HUD 到 core 的写面为 `HudCommand`。测试经注入 `dispatch` 收集命令，经 `subscribe` 注入 `WorldState`，与兄弟测试 `src/hud/__tests__/battlefield-task-dialog.cooldown.test.ts:61-89` 的姿势一致。票面所指无后缀兄弟文件在 R2 基线中不存在，实际同层范例为上述 `.cooldown.test.ts`。
- 组件的真实开框注入口是 `window.addEventListener(BATTLEFIELD_DISPATCH_OPEN_EVENT, ...)`，并校验同形状 detail，见 `src/hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts:51-55`、`:67-72`；world 的生产出口见 `src/world/scenes/BattlefieldScene.ts:1838-1844`。因此测试直接注入该 DOM 契约事件，无需实例化场景。
- core 总线的 `emitWorldEvent` 在 `src/core/bus.ts:43` 只接受 `WorldEvent` 并发往 world→core 通道；派单框不订阅该通道。本单按组件真实契约注入 DOM 事件，不伪造 core 事件类型。
- 提交仍复用 `buildTaskAssignCommand` 并展开预算字段，组件实现见 `src/hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts:186-210`；测试同时断言同源构造与注入 `dispatch` 收到的最终命令。

## 验收输出

### 类型检查

```text
$ npm run -s typecheck && npm run -s typecheck:tests
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797322398086_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797322398086_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=dcde963feddc0aada74f29a2ca93e5a35e6dd1e6bc0153347d72ab5bfd017aa2 files=14
```

组合命令退出码为 0；生成的 dist 清单未形成 git 改动。

### 架构法

```text
$ npx jest src/architecture/__tests__/architecture-laws.test.ts --silent=false 2>&1 | tail -6

Test Suites: 1 passed, 1 total
Tests:       14 passed, 14 total
Snapshots:   0 total
Time:        7.493 s
Ran all test suites matching /src\/architecture\/__tests__\/architecture-laws.test.ts/i.
```

### 相关测试

```text
$ npx jest src/hud/__tests__/battlefield-dispatch-dialog.test.ts src/world/__tests__/interaction-matrix.test.ts --runInBand --silent=false
PASS src/world/__tests__/interaction-matrix.test.ts
PASS src/hud/__tests__/battlefield-dispatch-dialog.test.ts

Test Suites: 2 passed, 2 total
Tests:       49 passed, 49 total
Snapshots:   0 total
Time:        5.665 s
Ran all test suites matching /src\/hud\/__tests__\/battlefield-dispatch-dialog.test.ts|src\/world\/__tests__\/interaction-matrix.test.ts/i.
```

### 全量 Jest

```text
$ npx jest --silent=false 2>&1 | tail -8
  browser Node-module build gate
    ✓ vite build succeeds without externalizing the five regression files (9272 ms)

Test Suites: 1 skipped, 806 passed, 806 of 807 total
Tests:       19 skipped, 12624 passed, 12643 total
Snapshots:   1 passed, 1 total
Time:        231.432 s
Ran all test suites.
```

命令退出码为 0，全量 0 失败；本次尾部没有出现 worker 未优雅退出提示。

## 写范围复核

`git diff --check` 通过。最终 `git status --short`：

```text
 M src/hud/__tests__/battlefield-dispatch-dialog.test.ts
?? reports/weak-model/battlefield-dispatch-f3-r4-20261215.md
```

改动只在合同允许路径内；`src/world/__tests__/interaction-matrix.test.ts` 保持 R2 原样。未 push、未合并。
