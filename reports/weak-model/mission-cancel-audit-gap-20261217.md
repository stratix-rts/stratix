# 任务取消审计缺口 —— 根因报告（task_1797480260230_14）

- 结论先行：**设计缺口（静默连坐 + 审计缺失），非相位机 bug**。相位机对 `cancel` 动作的裁决
  （任意非终态 → cancelled，mission-machine.ts:584-586）与终态不可追加检查点的守卫
  （mission-machine.ts:597-605，`appendMissionCheckpoint` 对终态 `reject`）都是**按契约工作**；
  缺的是**入口侧**没有任何一处取消接线在取消前落痕。
- 日期：2026-12-17
- 报告人：试锋（DSH worker）

## 一、现象与缺口形态

编组任务（mission）被取消后，检查点账上「查无此人」：confirmed 未派的任务被连坐取消时，
全程**零检查点、零事件**，事后无法回答「谁在什么时候、因为什么把它取消的」。
取消是终态（终态不改写历史），账面上没有一次补录的机会 —— 事前不记，事后永远查不到。

真机观察（专用实例 master 1363a9c3，2026-12-09）：`mission_1796739446230_10` 的挂载任务
在完成前被撤，编组任务落 cancelled，检查点账上没有任何取消相关条目（治理文档
§「pending 编组任务不可被挂 mission_id 角色」引述的真机事故同期形态）。

## 二、根因链（触发条件 + 行号）

### 2.1 相位机侧（按契约工作，非 bug）

- `packages/task-engine/src/mission-machine.ts`
  - :79 `TERMINAL_PHASES`（done / cancelled / removed）
  - :509-516 `case 'decide'`：pending + `decision:'reject'` → cancelled（**生产代码里没有派发点**，见 2.4）
  - :584-586 `case 'cancel'`：任意相位 `move(current, 'cancelled')` —— 相位机不问「谁取消的、为什么」
  - :597-605 `appendMissionCheckpoint`：**终态静默拒**（`reject(current)`）—— 取消后就没地方记了；
    账上限 `MAX_MISSION_CHECKPOINTS = 64`（packages/task-engine/src/types.ts:2），
    超出 slice 最旧淘汰（mission-machine.ts:597-599）
- `src/core/mission/manager.ts`
  - :667 `cancelMission`：`commit([{type:'cancel'}])` —— **只发动作，不带原因 / 不落检查点**
  - :1578 区域 `checkpointMission`（终态静默拒、空 note 拒）—— 写入口本身没缺口
- `src/core/runtime.ts:870-872` `mission.cancel` → `mission.cancelMission`（命令转译，无审计）；
  `:890-892` `mission.checkpoint` → `checkpointMission`（检查点通道在位，但取消前没人调用它）

### 2.2 触发条件：failed 连坐（本单补链的主缺口）

- `src/stratix-gateway/service/mission-report.ts:426-431`：failed 回报的收尾分流
  `settleMission → cancelMission`。例外档（hold :305 / awaiting_review :315 / reassign :345 /
  channel_transient :395 提前返回）之外，走到 :430 的都是「无例外」的连坐路径。
- 连坐前**没有**任何检查点 —— 这条自动链取消编组任务时账面无痕，是三入口里唯一无检查点的一条。
- 判据单源：`missionDispositionForTaskFailure`（mission-machine.ts:276-292）：
  `hold`（workspace_unavailable / zero_change）不取消；崩溃改判 `awaiting_review` 不取消；
  `idle_timeout` → `reassign` 不取消；null/未知码与其余词表 → `abort` 连坐取消。
- 触发条件复述：某挂载角色任务 failed 且分类码属 abort 档 ⇒ `deps.mission.cancelMission` 整单连坐。
  任务回报不携带人类可读的取消原因 ⇒ 按「补默认来源标注」口径落痕（写明系统裁决 + 分类码），
  不拒绝、不追问 —— 入口硬拒会把这条自动中止链打死。

### 2.3 MCP 面取消入口（两个工具）

- `src/stratix-gateway/mcp/tools/mission.ts`
  - `stratix_mission_cancel`：reason schema :2693-2699 已在位（回执带 reason），但 **abandoning 分支
    :2777 dispatch cancel 前零落痕**。
  - `stratix_mission_halt`：dispatch cancel :3081 前零落痕；schema `additionalProperties:false`
    且无 reason 入参 ⇒ 想带原因也带不进。
- `stratix_mission_confirm` 只派 accept（:2422）；全仓生产代码 grep 无 `decision:'reject'` 派发点
  （task.ts 的 reject 是**任务**审批，不是编组 decide）。

### 2.4 网关写域外的取消入口（残留缺口，如实记录）

- core 相位机 decide-reject：`mission-machine.ts:509-516` + `src/core/mission/manager.ts:664`
  （confirm commit 里 `decision !== 'accept'` 分支）+ `src/core/runtime.ts:868-870`（`mission.decide`）。
  生产代码无派发点 ⇒ 现阶段不可达；若未来有调用方，取消同样无审计。
- HUD「停止任务」：`src/hud/panels/command-catalog.ts:77`（catalog :33、:163、:249-252 构建
  `{type:'mission.cancel', missionId}`）、`src/hud/lib/command-registry.ts:283` 直接派发进 core 总线
  —— 不经过 MCP 工具层，网关写域外（core / hud 只读），只能记为 core / hud 侧后续项。

## 三、修复口径（本单已落）

**介质判定**：MCP / world-sync 面没有独立的 mission 事件流查询工具（world-sync 只做 core
WorldEvent 同名转发，`src/stratix-gateway/api/websocket/world-sync/endpoint.ts:72`；协议白名单
`src/stratix-gateway/api/websocket/world-sync/protocol.ts:488 :494` 已含 mission.cancel/checkpoint）；
checkpoints 已是 append-only 账、status 单条回显全量 ⇒ 检查点就是取消审计的既有介质，core 零改动。

**正文口径（单一真相源）**：`missionCancelAuditNote({source, reason?, taskId?})` 落在
`packages/task-engine/src/mission-machine.ts`（随 `export *` 经 index.ts 导出），三处入口共用；
时间戳由检查点本体 `{at, note}` 携带，正文不重复盖章（避免双份真相源）。
正文形状：`取消（cancelled）：来源=<task-failed|mission-cancel|mission-halt>；原因=<…|未提供原因（默认标注：调用方未携带）>；任务=<taskId|->；操作者=driver`。

**缺省原因口径**：「补默认来源标注」—— 不拒绝（入口硬拒打死 failed 连坐自动链）。

**次序铁律（先记后取消）**：检查点只在非终态可追加 ⇒ 必须先记。service 侧 manager 方法同步落账；
MCP 侧两命令经 `emitCommand`（src/core/bus.ts:42，同步 emitter）顺序处理。
派发前的既有拒绝（mission_not_found / mission_terminal / illegal_transition）都在检查点**之前**
抛出，终态拒绝不留孤账（守卫用例钉死）。

**三处接线**：

1. failed 连坐：`src/stratix-gateway/service/mission-report.ts` 新增 `cancelMissionWithAudit`
   （:430 调用；先 `checkpointMission`，后 `cancelMission`，返回值语义不变）。
2. `stratix_mission_cancel`：abandoning 分支 dispatch cancel **前**派 `mission.checkpoint`；
   撤掉路径（mission.remove，draft/pending → 从名册消失）不产生 cancelled 相位，不写审计。
3. `stratix_mission_halt`：新增可选 `reason` 入参（schema `additionalProperties:false` 下加
   optional string ≤200 码点），dispatch cancel 前派 `mission.checkpoint`，回执新增 `audit` 字段
   （与检查点同源同一行文案）。

## 四、守卫

- `packages/task-engine/tests/mission-cancel-audit.test.ts`：正文 builder 单测（三来源标记、
  四要素形状、缺省标注、trim、`任务=-`、时间戳不进正文）。
- `src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts`：连坐先检查点后 cancelled
  （分类码点名、时间戳在本体）、例外档（workspace_unavailable / idle_timeout）零取消审计。
- `src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts`：放弃 / 叫停先检查点后取消、
  缺省原因默认标注、撤掉路径零审计、终态拒绝零孤账。
- 既有断言如实更新（放行路径现在多一条审计命令，序列断言纳入它；**拒绝路径的零派发钉子全部原样通过**
  —— 审计派发在所有守卫 throw 之后，语义不破）：
  - `mission-report.test.ts` 需求门 failed 用例（原 :401）：failed 路径现在恰有一条取消审计检查点。
  - `mission-release-port.test.ts` 6 处、`mission-release-port-race.test.ts` 2 处、
    `requirement-gate-tools.test.ts` 1 处：`[mission.cancel]` → `[mission.checkpoint, mission.cancel]`
    （checkpoint 断言带 `来源=mission-cancel`）。

## 五、D4 治理文档

`docs/MISSION-GOVERNANCE.md` 新增 §「取消审计链口径（task_1797480260230_14）」：
介质判定、正文口径、缺省原因口径、次序铁律、三入口接线表、自动取消触发条件表
（判据单源 missionDispositionForTaskFailure；词表照抄 result.ts:185-210 只读词表，未改动）、
守卫清单、覆盖范围边界（core decide-reject 与 HUD 停止任务 = core/hud 侧后续项，写域红线理由）。

## 六、验收

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型（包） | `npm run typecheck` | ✅ 通过（含 task-engine dist 重建） |
| 类型（app） | `npm run typecheck:app` | ✅ 通过 |
| 单测 | `npx jest packages/task-engine src/stratix-gateway --silent` | ✅ 全绿（数字见聊天正文） |
