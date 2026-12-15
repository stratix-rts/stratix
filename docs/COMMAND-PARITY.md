# COMMAND-PARITY —— 界面命令与 MCP 工具对等矩阵

> 状态：**已落地**（2026-12-08，mission_1796653799586_19 K1）。
> 目的：把「界面能做的，agent 也要能做；做不到的要写明」从口头约定变成**机器可判定、进每条任务验收**的检查 ——
> 新增一条界面命令却不登记，测试就红，不是 warning。

界面（HUD）能发的每条命令都是 `src/core/types.ts` 里 `HudCommand` 联合类型的一个成员；
agent 那一侧能用的只有 MCP 工具面（`src/stratix-gateway/mcp/tools/*.ts`）。
两侧不对等，agent 就只能看着界面能做的事做不了，而且没人会发现 —— 这张矩阵就是为了让人发现。

- **依据**：Every《Agent-native Architectures》；owner 2026-12-07 22:29 拍板立为架构铁律。
- **铁律口径**：每条 `HudCommand` 必须落到三种状态之一 ——
  - `COVERED`：MCP 工具面有对应派发；
  - `UI_ONLY`：只给界面用，账本里写明原因（为什么 agent 不需要 / 不该有）；
  - `GAP`：界面能做、agent 经 MCP 做不了，账本里挂上负责补齐它的编组任务。
- **维护位置**：
  - 账本（人改）：`src/architecture/command-parity-ledger.ts` —— 每条命令恰好登记一次，裁决由人做；
  - 取数器（平时不改）：`src/architecture/command-parity.ts` —— 用 TypeScript AST 从源码取「界面有哪些命令」「MCP 派发了哪些命令」，只取数、不裁决；
  - 测试：`src/architecture/__tests__/command-parity.test.ts` —— 账实对账，每条任务的验收都会跑 `npx jest src/architecture`；
  - 本文：矩阵表由账本生成，测试逐行比对 —— 账本变了文档没跟着变就红。

## 现状

COVERED 27 / UI_ONLY 17 / GAP 6（共 50 条 HudCommand，2026-12-12 实测：mission_1796679285548_11 首批 —— 通用叫停 / 审批 / 相机四条；@since v3.47 task_1797248631889_28 增 `settings.locale` → UI_ONLY 17；mission_1797317009199_101 增 `mission.withdraw-confirm` → COVERED 27）

- 6 条 GAP 全部挂在后续编组任务 `mission_1796679285548_11`（次批：`unit.move` / `unit.group.assign` / `unit.group.recall` / `unit.select` / `pipeline.start` / `character.appearance.update`），补齐之前界面能做、agent 做不了的就是这 6 件。
- 统计行由测试按账本现算并比对；账本一变，这一行与下面的矩阵表必须跟着变。

## 矩阵

表由账本生成，**不要手改**。在仓库根目录跑下面这条命令，把输出原样贴到表头下面（`tsx` 是仓内已有的依赖）：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsx -e "import { COMMAND_PARITY_LEDGER } from './src/architecture/command-parity-ledger'; console.log('|---|---|---|---|---|'); for (const e of COMMAND_PARITY_LEDGER) console.log('| \`' + e.command + '\` | ' + e.status + ' | ' + (e.tool ? '\`' + e.tool + '\`' : '—') + ' | ' + (e.followUp ?? '—') + ' | ' + (e.reason ?? '—') + ' |');"
```

| 命令 | 状态 | MCP 工具 | 后续单 | 说明 |
|---|---|---|---|---|
| `mission.create` | COVERED | `stratix_mission_create` | — | — |
| `mission.assign` | COVERED | `stratix_mission_create` | — | — |
| `mission.confirm` | COVERED | `stratix_mission_confirm` | — | — |
| `mission.remove` | COVERED | `stratix_mission_cancel` | — | — |
| `mission.cancel` | COVERED | `stratix_mission_halt` | — | 通用叫停（任意非终态 → cancelled，留墓碑）由 stratix_mission_halt 提供（mission_1796679285548_11）；stratix_mission_cancel 的「撤掉」路径与两条窄口（需求门放弃出口 / 挂载结清释放口）派的是同一条 mission.cancel。 |
| `mission.checkpoint` | COVERED | `stratix_mission_checkpoint` | — | — |
| `mission.decompose` | COVERED | `stratix_mission_decompose` | — | — |
| `mission.complete` | COVERED | `stratix_mission_complete` | — | — |
| `mission.withdraw-confirm` | COVERED | `stratix_mission_withdraw` | — | — |
| `character.create` | COVERED | `stratix_character_create` | — | — |
| `character.delete` | COVERED | `stratix_character_delete` | — | — |
| `character.name.update` | COVERED | `stratix_character_edit` | — | — |
| `character.persona.update` | COVERED | `stratix_character_edit` | — | — |
| `character.model.update` | COVERED | `stratix_character_edit` | — | — |
| `character.contextEnabled.update` | COVERED | `stratix_character_edit` | — | — |
| `task.assign` | COVERED | `stratix_task_assign` | — | — |
| `task.cancel` | COVERED | `stratix_task_cancel` | — | — |
| `task.steer` | COVERED | `stratix_task_steer` | — | — |
| `task.approve` | COVERED | `stratix_task_approve` | — | — |
| `task.reject` | COVERED | `stratix_task_reject` | — | — |
| `camera.overview` | COVERED | `stratix_camera_enter_overview` | — | — |
| `camera.exit-overview` | COVERED | `stratix_camera_exit_overview` | — | — |
| `camera.center` | COVERED | `stratix_camera_center` | — | — |
| `unit.focus` | COVERED | `stratix_camera_focus_unit` | — | — |
| `session.interrupt` | COVERED | `stratix_session_interrupt` | — | — |
| `session.resume` | COVERED | `stratix_session_resume` | — | — |
| `session.fork` | COVERED | `stratix_session_fork` | — | — |
| `ui.navigate` | UI_ONLY | — | — | 纯视图态：切 HUD 子屏，agent 没有屏可导航。 |
| `theme.set` | UI_ONLY | — | — | 本地外观偏好，不改变任何世界状态。 |
| `hud.layer.set` | UI_ONLY | — | — | HUD 图层显隐，纯表现层。 |
| `hud.layer.hold` | UI_ONLY | — | — | HUD 图层临时保持，纯表现层。 |
| `settings.locale` | UI_ONLY | — | — | 语言偏好：切换界面文案的显示语言，不改变任何世界状态。 |
| `selection.reset` | UI_ONLY | — | — | 清空框选是单位选择的视图态，本身不改世界。 |
| `link.open` | UI_ONLY | — | — | 打开外部会话连接要人在界面完成配对与授权。 |
| `link.resume` | UI_ONLY | — | — | 恢复外部会话连接由人发起（涉及人的会话）。 |
| `link.reconnect` | UI_ONLY | — | — | 重连外部会话连接由人发起（涉及人的会话）。 |
| `link.close` | UI_ONLY | — | — | 关闭外部会话连接由人发起（涉及人的会话）。 |
| `cache.clear` | UI_ONLY | — | — | 本地缓存清理，不对应任何 agent 目标。 |
| `camera.shake` | UI_ONLY | — | — | 镜头震动是瞬态表现，不进 WorldState。 |
| `focus.unit` | UI_ONLY | — | — | 单位描边与引导弧线是瞬态联动表现。 |
| `camera.director` | UI_ONLY | — | — | 导演模式是演示用的镜头编排开关。 |
| `project.enter` | UI_ONLY | — | — | MCP 不持有「当前项目」视图态，各工具显式传 instance。 |
| `project.exit` | UI_ONLY | — | — | MCP 不持有「当前项目」视图态，各工具显式传 instance。 |
| `chat.send` | UI_ONLY | — | — | 发往外部会话（link）的消息由人在界面发起；agent 对外发送需 owner 明确授权，未开放。 |
| `unit.move` | GAP | — | mission_1796679285548_11 | 移动单位的世界位置，MCP 无工具。 |
| `unit.group.assign` | GAP | — | mission_1796679285548_11 | 把单位编入编组，MCP 无工具。 |
| `unit.group.recall` | GAP | — | mission_1796679285548_11 | 把编组召回，MCP 无工具。 |
| `unit.select` | GAP | — | mission_1796679285548_11 | 选择单位（unit.move 的输入），MCP 无工具。 |
| `pipeline.start` | GAP | — | mission_1796679285548_11 | 启动一条流水线，MCP 无工具。 |
| `character.appearance.update` | GAP | — | mission_1796679285548_11 | 改角色外观；stratix_character_edit 不含外观。 |

## `project.enter` / `project.exit` 的读数口径（@since task_1797315546311_14 · 路线 B）

上面两条 UI_ONLY 的裁决（账本原文：**MCP 不持有「当前项目」视图态，各工具显式传 instance**）本轮**落到代码里**了 —— 账本与矩阵表两行原文不变（裁决本身没变，只是从「约定」变成「实现」）。

- **事故背景**（`reports/weak-model/mission_unknown_character_root_cause.md`）：core 的状态层纪律是「一份 store 一次只装一个副本的实体」—— `project.enter` / `project.exit` 走 `store.replaceEntities(...)` 整份替换；界面一切副本 / 一退大厅，MCP 驾驶面（只读 store 的那一侧）就把**别的副本的实体**换没了（2026-12-07 真机事故：`stratix_task_assign` 连续回 `unknown_character`）。
- **本轮的裁决（owner 拍板两次）**：**驾驶面按副本显式取数，缺省默认沙盒 `wsp_sandbox`** —— 界面切副本 / 退大厅**不再影响驾驶面读数**；界面投影语义不变（界面停在别的副本时仍然只看到那个副本的实体）。
- **落点**：`McpHost` 新增只读端口 `getWorldStateForInstance(instanceId)`（生产实现 = app 层「各副本实体镜像」，见 `src/app/services/persistence/instance-loader-mirror.ts`）；工具层经 `src/stratix-gateway/mcp/tools/common.ts` 的 `readWorldState(host, instanceId)` 取数。
- **各工具的缺省**：`stratix_registry`（名册）与 `stratix_world_snapshot`（战场快照）缺省读**沙盒那份**；角色守门（派单 / 对话）读**角色归属副本**那份（角色在活 store 里就在活 store 那本，否则回落到驾驶面那份，缺省沙盒）；`stratix_context_*` 的 `instance_id` 缺省 = 沙盒（显式传别的副本照旧）；**各工具的入参契约一个字没改**（没有新增必填参数）。
- **仍然只读界面那一份的**（本轮刻意不改，各有理由）：写后回读与差分基准（写落在 store 当前装的那本副本里，回读必须读同一处）、作用域判据（驱动权归属 / 交付归属 / 端点作用域 —— 错误信封里的 `active_instance` 逐字不变）、界面投影本身。
- **仍未修的另一半（需升级）**：读数已经按副本分层，**写路径仍跟着界面当前装的那本副本**（core 的 `assignTask` 用 `target.instanceId ?? scopeOf(state.activeInstanceId)`）；彻底修好需要 instance 存储模型级的改动（超出读数层）。详见 `reports/weak-model/task_1797315546311_14.md` §6。

## 新增命令怎么登记

三步，缺一步测试就红：

1. 在 `src/core/types.ts` 的 `HudCommand` 加类型（成员必须是对象字面量，`type` 是字符串字面量 —— 其它形状取数器会直接抛错）。
2. 在账本 `src/architecture/command-parity-ledger.ts` 登记一条：
   - `COVERED`：要同时补 MCP 工具（在 MCP 工具面派发 `{ type: '<命令>' }`）并点名 `tool`；
   - `UI_ONLY`：写 `reason`（至少 8 个字符，一句话写清为什么 agent 不需要 / 不该有）；
   - `GAP`：写 `reason` 并挂 `followUp`（编组任务 id，形如 `mission_<数字>_<数字>`）。
3. 按上面那条命令重新生成矩阵表，替换 `## 矩阵` 下的数据行，并更新 `## 现状` 的统计行。

不登记测试就红。下面三种情况都会被 `npx jest src/architecture` 拦下：新命令不在账本里；MCP 补了派发、账本却没改成 `COVERED`；`COVERED` 点名的工具在 MCP 源码里不存在。

## 双向都没有的命令

- 目前没有。K1 时唯一一条双向都缺的 `mission.complete`（关单）已由 K2 补上：`HudCommand.mission.complete` + MCP 工具 `stratix_mission_complete`（`docs/MCP-SPEC.md` §2.22），登记在上面的矩阵里（COVERED，计入共 48 条）。
- 挂了 `mission_id` 的角色任务 completed 会把编组任务推进到 `awaiting_review`；父会话复核后再用 `stratix_mission_complete` 显式关单。没有挂角色任务的编组任务（纯文档单、人工推进的单）也走同一工具，两条路都由 core 的 `completeMission` 裁决（聚合验收门不因人工关单放宽）。

## 不入矩阵的 MCP 侧工具

矩阵只管 `HudCommand`（界面 → agent 方向）。MCP 面上还有**没有对应界面命令**的工具 —— 界面不走命令总线做这些事（它直接读 HTTP 投影，或压根没有这个界面动作），所以它们不进上面的账本与矩阵（不占 COVERED/UI_ONLY/GAP 三态的任何一格），登记在 `docs/MCP-SPEC.md`。

**只读清单/查询类**（界面同源数据走 /api/needs-you 或直接读投影）：`stratix_task_result` / `stratix_task_list` / `stratix_task_wait`（§2.52–§2.54）与 `stratix_unmerged_deliveries`（§2.55，task_1797175679268_3 —— 未并回交付只读清单，界面同源数据走 /api/needs-you 的第七类「未并回交付」）。

**方案双轨两件**（v1.56，task_1797188373044_1）：`stratix_mission_dualtrack`（§2.56 —— 把同一份方案需求派给 2–3 个**不同模型族**的角色独立解题，一次原子落库）与 `stratix_dualtrack_synthesize`（§2.57 —— 把双轨各轨道的对比结论落成一份合成记录 + 追加一行 append-only 审计账本）。这两件**是写工具但也不进矩阵**，理由与只读那一类不同、要说清楚：

- 它们**刻意不派 `HudCommand`**。双轨派生走的是 core 编组任务写入面的**窄口端口**（`McpHost.missionWriter` → `MissionManager.dualTrackMission`），合成记录则落在文件面（`<dataDir>/dualtrack/<mission_id>/`）—— 两者都不是界面动作：`HudCommand` 的契约文件 `src/core/types.ts` 不在本单的文件范围内，且「把一条需求派成互不同族的多条解题线」「把对比结论落盘留痕」在界面上**没有对应的按钮**（界面能建单、能拆解，但不能替人选「哪几个模型族来比」—— 那是对等裁决，属 agent 与人的活儿，不是界面状态）。
- 因此它们**不占 COVERED / UI_ONLY / GAP 三态的任何一格**：矩阵的三态描述的是「一条界面命令在 agent 侧有没有对应」，而这两件在界面侧**压根没有命令**。按矩阵自己的口径（「矩阵只管 HudCommand」），这类工具登记在 `docs/MCP-SPEC.md`（§2.56 / §2.57）即可，不进账本、不进矩阵表。
- 矩阵统计行（COVERED 26 / UI_ONLY 16 / GAP 6）**不受它们影响** —— 账本与矩阵表逐行一致由 `src/architecture/__tests__/command-parity.test.ts` 钉住（`src/architecture/` 不在本单写范围内，本单**未改**账本，也**未改**矩阵表的数据行）。

## 维护规则

- GAP 补齐当天就把账本改成 `COVERED`（测试会红着提醒）。
- `UI_ONLY` 改判要有 owner 或父会话的书面理由。
- 不在测试里放无条件豁免。

## 后续

- **通用的叫停已补齐**（mission_1796679285548_11 首批）：`stratix_mission_halt` 派 core 既有的 `mission.cancel`，任意非终态相位（draft / pending / running / awaiting_review）→ `cancelled` 留终态墓碑 —— 与界面顶栏「停止任务」同一个动作。`stratix_mission_cancel` 的语义**一个字没动**（它仍是「撤掉没开工的」+ 两条窄口：需求门放弃出口 / 挂载结清释放口）。账本的 `mission.cancel` 行按本批要求指向新工具 `stratix_mission_halt`。
- **审批已补齐**：`stratix_task_approve` / `stratix_task_reject` 派 core 既有的 `task.approve` / `task.reject`；批准回 running，驳回保持 awaiting_approval 并写 rejectedAt，可重提。
- **相机四条已补齐**：`stratix_camera_enter_overview` / `stratix_camera_exit_overview` / `stratix_camera_center` / `stratix_camera_focus_unit` 派 core 既有的 `camera.overview` / `camera.exit-overview` / `camera.center` / `unit.focus`（core 转发同名 WorldEvent，世界层落位）。
- **方案双轨两件已交付**（v1.56，task_1797188373044_1）：`stratix_mission_dualtrack` / `stratix_dualtrack_synthesize`（§2.56 / §2.57）—— 界面侧没有对应命令、也不派 `HudCommand`，按矩阵口径**不入矩阵**（理由见上面「不入矩阵的 MCP 侧工具」一节）。
- **剩下的 6 条 GAP**（`unit.move` / `unit.group.assign` / `unit.group.recall` / `unit.select` / `pipeline.start` / `character.appearance.update`）仍在 `mission_1796679285548_11` 的次批里。
