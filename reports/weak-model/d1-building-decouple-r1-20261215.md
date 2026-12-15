# D1 裁决落地：建筑静态化 + 任务标识归单位（R1）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797343946914_17/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/d1-building-decouple-r1
```

- 任务：`task_1797343946914_17`；编组：`mission_1797340645402_5`。
- 基线：`master` / `6d2c7935`；执行：绘岚。
- 状态：进行中，本稿先于实现落盘，后续补改动面、对照与验收结果。
- 权威口径：票面 D1 裁决；已通读 `OWNER-REVIEW-2026-12-14.md` §十、§十一。工作区所入库文件实际止于 §十五，未含票面所指 §二十三；实现与测试注释按票面明确转述的 §二十三结论落笔，不虚构原文。

## 目标

建筑只呈现按包配方确定的静态设施形态；当前任务标识只挂 agent 单位。历史任务不新增任何建筑渲染，办公桌文件形态不在本单实现。设施 × kind → 工位语义保持不变。

## 改动面清单（实施中）

待补。

## 解耦前后对照（实施中）

待补。

## 验收（待执行）

- `npm run typecheck`
- `npx jest src/world src/hud --silent`
