# 玩法最小集 R2 收尾交付报告

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797070658152_33/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797070658152_33
```

## 一、身份、提交接入与范围

- 角色：衡镜；自报模型：`k3.1-pro`（本任务上游角色配置）；Harness：`kimi-code` / Kimi Code CLI。未以上游配置之外的固定型号信息作结论。
- 本任务：`task_1797070658152_33`；基线：master `7aabe1fb`。
- 已执行 `git cherry-pick 2d348ff4`，无冲突、无手工绕过；上一轮提交在本分支对应新提交 `3dabc5dc`，27 个文件、1389 行新增、34 行删除。
- 相对基线的 27 个文件全部位于合同允许的 `src/world`、`src/hud`、`src/core`、`src/app/services`、`src/app/__tests__`、`src/app/main/main-entry.ts`、`src/stratix-gateway`、`e2e-tests/`、`reports/` 内；未触碰 forbidden 路径。
- 本单除本报告外零新增源码改动；未 push、未开 PR、未 merge。

## 二、上一轮任务、失败原因与父会话裁定

- 上一轮任务：`task_1797067597906_22`（玩法最小集：战场内批准/驳回、集火接「加一轮尝试」、完成飘真实经验），成果提交为 `2d348ff4`，分支 `stratix/task_1797067597906_22`。
- G2 失败原因：`write_scope_violation`，判定越界的 4 个文件为：
  1. `e2e-tests/play-layer/capture.ts`
  2. `e2e-tests/play-layer/harness.ts`
  3. `e2e-tests/play-layer/index.html`
  4. `src/app/main/main-entry.ts`
- 父会话复核裁定：以上均属 **SPEC 漏允许**，不是功能实现自行越界。`e2e-tests/` 是 master 既有顶层惯例目录，截图 harness 放在该目录合规；`main-entry.ts` 是新组件 `battlefield-task-dialog` 的必经挂载点，其 +20 行全部用于挂载、事件接线和卸载。
- 本轮合同已显式允许上述路径，因此通过原提交 cherry-pick 合规接入，没有重写或拆分上一轮成果。

## 三、27 文件改动清单与三动作落点

### 批准 / 驳回卡

1. `src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts`：新增战场任务卡，按选中单位的待审批任务打开计划卡，并承载集火确认态。
2. `src/hud/theme/layer-tokens.ts`：登记任务卡焦点层与遮挡层级。
3. `src/app/main/main-entry.ts`：挂载、事件订阅、重试端口注入及卸载清理。
4. `src/app/__tests__/battlefield-play-layer.e2e.test.ts`：覆盖批准、驳回、关闭防重弹和真实追加轮次。

关键落点：计划卡文案与两种模式在 `src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts:157`；批准、驳回分别构造既有命令在同文件 `:226`、`:228`；生产挂载在 `src/app/main/main-entry.ts:1470`，卸载在 `:2601`。

### 集火追加一轮尝试

5. `src/world/scenes/BattlefieldScene.ts`：右键命中有失败任务的单位时只上报集火手势，不再伪造移动或支援效果。
6. `src/world/bridge/bus-adapter.ts`：桥接 `unit.focus-fire`，并转发后续真实经验事件。
7. `src/world/dev/main.ts`：补充集火请求、成功、失败事件的开发观测输出。
8. `src/world/__tests__/interaction-matrix.test.ts`：更新右键集火交互矩阵断言。
9. `src/core/runtime.ts`：解析单位最新失败任务，校验失败相位和正整数轮次，再调用注入端口。
10. `src/core/types.ts`：定义集火事件、`TaskRetryResult` 与 `task.steer` 的可选追加轮次载荷。
11. `src/hud/panels/agent-catalog.ts`：构造一次仅追加一轮的 `task.steer` 集火变体。
12. `src/app/services/task-board-client.ts`：读取真实评估上下文并提交 `continue + additionalAttempts`。
13. `src/app/services/task-retry.ts`：统一发射真实确认成功或失败回执。
14. `src/stratix-gateway/service/stratix-service.ts`：把 `taskRetry` 端口接入 core runtime。
15. `src/stratix-gateway/service/boot.ts`：连接真实评估-优化自循环服务并返回后端轮次。
16. `src/app/services/remote-store/remote-store.ts`：同步远程上下行事件白名单说明。
17. `src/stratix-gateway/api/websocket/world-sync/protocol.ts`：校验并放行集火手势、确认回执及真实经验事件。
18. `src/stratix-gateway/api/websocket/world-sync/__tests__/protocol.test.ts`：覆盖新增上下行协议与非法数值拒绝。

关键落点：战场手势在 `src/world/scenes/BattlefieldScene.ts:1637`；core 的失败任务解析与轮次校验在 `src/core/runtime.ts:1105`、`:950`；真实 HTTP confirmation 在 `src/app/services/task-board-client.ts:91`，其中 `decision: 'continue'` 和 `additionalAttempts` 位于 `:106`、`:108`；卡片确认结果回显在 `src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts:76`。

### 完成飘真实经验

19. `src/world/objects/task-fx.ts`：定义经验飘字样式，只格式化有限正数经验值。
20. `src/world/objects/task-fx-layer.ts`：创建、跟随、淡出并销毁单位头顶经验飘字。
21. `src/world/__tests__/exp-gain-flow.e2e.test.ts`：验证执行环完成、经验事件、角色经验和战场飘字使用同一数值。

关键落点：`exp.gained(task_completed)` 在 `src/world/bridge/bus-adapter.ts:647` 原值转发；场景按角色定位单位在 `src/world/scenes/BattlefieldScene.ts:1186`；真实数值格式化在 `src/world/objects/task-fx.ts:111`，飘字生命周期在 `src/world/objects/task-fx-layer.ts:386`。

### 浏览器验收与视觉证据

22. `e2e-tests/play-layer/capture.ts`：启动真实服务、WebSocket、Vite 与 Chromium，驱动三动作并检查真实轮次。
23. `e2e-tests/play-layer/harness.ts`：连接远程 store、战场场景和任务卡。
24. `e2e-tests/play-layer/index.html`：浏览器验收入口。
25. `reports/play-layer/approval-card.png`：批准/驳回卡截图。
26. `reports/play-layer/focus-confirmation.png`：集火真实确认回执截图。
27. `reports/play-layer/completion-exp.png`：任务完成真实经验飘字截图。

## 四、测试复跑、flake 记录与截图引用

### 新增 e2e 用例

以下 5 个新增用例均在指定全量 Jest 命令中通过（5/5）：

1. `端到端：点击待审批单位弹出计划卡，批准后任务真实回到 running`（`src/app/__tests__/battlefield-play-layer.e2e.test.ts:107`）
2. `审批卡手动关闭后，同一任务的后续广播不会重新弹出`（同文件 `:121`）
3. `端到端：点击待审批单位弹出计划卡，驳回后任务真实 failed(rejected)`（同文件 `:133`）
4. `端到端：右键失败单位，经确认卡提交 continue + additionalAttempts，真实追加轮次并回显`（同文件 `:291`）
5. `端到端：任务执行环完成产生 exp.gained，战场飘字使用同一真实数值`（`src/world/__tests__/exp-gain-flow.e2e.test.ts:29`）

### 指定命令复跑数字

- `npx tsc --noEmit`：退出码 0，**0 error**；本检出中的 `@stratix-rts/task-engine` 按本工作区解析。
- `npx jest src/world src/hud src/core src/app/__tests__ src/app/services src/stratix-gateway --silent`：557 套通过、1 套失败、1 套跳过；9088 个用例通过、1 个失败、6 个跳过，共 9095 个用例。唯一失败是合同指定的 `src/app/__tests__/delivery-gate-service.test.ts` 中「超时杀整棵树：bash 的孙进程（jest worker 同款，sleep 300 代替）一并被收走，执行器不等孤儿」，`src/app/__tests__/delivery-gate-service.test.ts:563` 期望进程已退出但仍观测为存活。
- 按 flake 纪律在同一 worktree 单独执行 `npx jest src/app/__tests__/delivery-gate-service.test.ts --silent`：同一用例仍失败，**14/15 通过**，其余 14 个用例通过。按父会话提供的已验证事实记录：**上一轮服务侧 gate 与 master 基线同用例均通过（master 已验证 15/15）**。
- 未跳过该用例、未改断言、未放宽超时，也未把该既有环境相关失败冒充全绿。除该合同指定 flake 外，指定 Jest 集合无其他失败。
- 验证暴露真实缺陷后的最小修复：**无新增修复**。失败仅命中上述合同明确处理的既有用例，因此保持源码与测试原样。

### 三张截图

以下文件均随 cherry-pick 落盘，本轮已实际读取确认图像内容，未重新生成或伪造视觉证据：

- 批准/驳回卡：[`reports/play-layer/approval-card.png`](../play-layer/approval-card.png) — 可见计划全文及「驳回」「批准」按钮。
- 集火确认：[`reports/play-layer/focus-confirmation.png`](../play-layer/focus-confirmation.png) — 可见真实回执「当前第 2 轮 / 上限 2 轮、确认记录 1 条」。
- 完成经验：[`reports/play-layer/completion-exp.png`](../play-layer/completion-exp.png) — 可见单位头顶「+50 EXP · 完成任务」。
