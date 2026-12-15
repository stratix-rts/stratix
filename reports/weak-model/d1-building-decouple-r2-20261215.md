# R2 返修 D1 测试账目：恢复用例 + 逐条归因

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797347815803_26/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/d1-building-decouple-r2
```

- 任务：`task_1797347815803_26`；编组：`mission_1797347730775_35`；执行：绘岚。
- 源码基点：`eeae069530bc04fefb764c01db2cc3dd5b8b31eb`；测试基线：`6d2c7935`。
- 状态：进行中，本稿先于修复落盘。
- 评审原文核验：工作区及 R1 分支的 `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` 均实际止于 §十五，未含派单所指 §二十三。R1 报告也记录同一事实。本报告只引用派单明确转述的 D1 结论：「D1 裁决落地：建筑静态化与任务阶段解耦」，以及源码注释对裁决的转述；不虚构 §二十三原文。

## 执行口径

1. 被测面与行为未变的既有用例原样保留。
2. D1 改变的行为按运行事实改断言，逐条记录原断言、事实与理由。
3. 只有功能确由 D1 移除的被测面才允许删除用例，并逐条归因。
4. 测试数按 `6d2c7935` 与交付树逐文件对账，总数不得净减。

## 失败与处理台账

待首轮 `npx jest src/world src/hud --silent` 结果。

## 删除 / 改写清单及归因

待补。

## 用例数对账

待补。每文件格式：基线数 → 交付数（差值）。

## 验收

待补：`npm run typecheck`、`npx jest src/world src/hud --silent`、越界文件检查。
