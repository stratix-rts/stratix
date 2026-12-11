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

COVERED 20 / UI_ONLY 16 / GAP 12（共 48 条 HudCommand，2026-12-12 实测：mission_1797008960193_18 S3 —— 新增 `task.steer`）

- 12 条 GAP 全部挂在后续编组任务 `mission_1796679285548_11`，补齐之前界面能做、agent 做不了的就是这 12 件。
- 统计行由测试按账本现算并比对；账本一变，这一行与下面的矩阵表必须跟着变。

## 矩阵

表由账本生成，**不要手改**。在仓库根目录跑下面这条命令，把输出原样贴到表头下面（`tsx` 是仓内已有的依赖）：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsx -e "import { COMMAND_PARITY_LEDGER } from './src/architecture/command-parity-ledger'; for (const e of COMMAND_PARITY_LEDGER) console.log('| \`' + e.command + '\` | ' + e.status + ' | ' + (e.tool ? '\`' + e.tool + '\`' : '—') + ' | ' + (e.followUp ?? '—') + ' | ' + (e.reason ?? '—') + ' |');"
```

| 命令 | 状态 | MCP 工具 | 后续单 | 说明 |
|---|---|---|---|---|
| `mission.create` | COVERED | `stratix_mission_create` | — | — |
| `mission.assign` | COVERED | `stratix_mission_create` | — | — |
| `mission.confirm` | COVERED | `stratix_mission_confirm` | — | — |
| `mission.remove` | COVERED | `stratix_mission_cancel` | — | — |
| `mission.cancel` | COVERED | `stratix_mission_cancel` | — | 只对「running 且挂着未通过需求门」的编组任务开放放弃出口（mission_1796698998842_32 R1）；通用的叫停（任意非终态 → cancelled，留墓碑）仍只在界面，后续见 mission_1796679285548_11。 |
| `mission.checkpoint` | COVERED | `stratix_mission_checkpoint` | — | — |
| `mission.decompose` | COVERED | `stratix_mission_decompose` | — | — |
| `mission.complete` | COVERED | `stratix_mission_complete` | — | — |
| `character.create` | COVERED | `stratix_character_create` | — | — |
| `character.delete` | COVERED | `stratix_character_delete` | — | — |
| `character.name.update` | COVERED | `stratix_character_edit` | — | — |
| `character.persona.update` | COVERED | `stratix_character_edit` | — | — |
| `character.model.update` | COVERED | `stratix_character_edit` | — | — |
| `character.contextEnabled.update` | COVERED | `stratix_character_edit` | — | — |
| `task.assign` | COVERED | `stratix_task_assign` | — | — |
| `task.cancel` | COVERED | `stratix_task_cancel` | — | — |
| `task.steer` | COVERED | `stratix_task_steer` | — | — |
| `session.interrupt` | COVERED | `stratix_session_interrupt` | — | — |
| `session.resume` | COVERED | `stratix_session_resume` | — | — |
| `session.fork` | COVERED | `stratix_session_fork` | — | — |
| `ui.navigate` | UI_ONLY | — | — | 纯视图态：切 HUD 子屏，agent 没有屏可导航。 |
| `theme.set` | UI_ONLY | — | — | 本地外观偏好，不改变任何世界状态。 |
| `hud.layer.set` | UI_ONLY | — | — | HUD 图层显隐，纯表现层。 |
| `hud.layer.hold` | UI_ONLY | — | — | HUD 图层临时保持，纯表现层。 |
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
| `task.approve` | GAP | — | mission_1796679285548_11 | 审批待批准的角色任务，目前只有界面能点。 |
| `task.reject` | GAP | — | mission_1796679285548_11 | 驳回待批准的角色任务，目前只有界面能点。 |
| `unit.move` | GAP | — | mission_1796679285548_11 | 移动单位的世界位置，MCP 无工具。 |
| `unit.group.assign` | GAP | — | mission_1796679285548_11 | 把单位编入编组，MCP 无工具。 |
| `unit.group.recall` | GAP | — | mission_1796679285548_11 | 把编组召回，MCP 无工具。 |
| `unit.select` | GAP | — | mission_1796679285548_11 | 选择单位（unit.move 的输入），MCP 无工具。 |
| `unit.focus` | GAP | — | mission_1796679285548_11 | 把镜头对到某个单位；截图型 agent 需要。 |
| `camera.center` | GAP | — | mission_1796679285548_11 | 把镜头对到世界点；截图型 agent 需要。 |
| `camera.overview` | GAP | — | mission_1796679285548_11 | 进入全局总览；截图型 agent 需要。 |
| `camera.exit-overview` | GAP | — | mission_1796679285548_11 | 退出总览回战场（界面自 wave 2a 起已有），MCP 无工具。 |
| `pipeline.start` | GAP | — | mission_1796679285548_11 | 启动一条流水线，MCP 无工具。 |
| `character.appearance.update` | GAP | — | mission_1796679285548_11 | 改角色外观；stratix_character_edit 不含外观。 |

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

- 目前没有。K1 时唯一一条双向都缺的 `mission.complete`（关单）已由 K2 补上：`HudCommand.mission.complete` + MCP 工具 `stratix_mission_complete`（`docs/MCP-SPEC.md` §2.22），登记在上面的矩阵里（COVERED，计入共 47 条）。
- 关单的常规路径仍是「挂了 `mission_id` 的角色任务 completed 自动收尾」；`mission.complete` 只是给没有挂角色任务的编组任务（纯文档单、人工推进的单）补的出口，两条路走 core 的同一个 `completeMission`（聚合验收门不因人工关单放宽）。

## 维护规则

- GAP 补齐当天就把账本改成 `COVERED`（测试会红着提醒）。
- `UI_ONLY` 改判要有 owner 或父会话的书面理由。
- 不在测试里放无条件豁免。

## 后续

- `mission.cancel`（mission_1796698998842_32 R1）这次只补了「需求门卡住」这一种情形：running 的编组任务挂着未通过的需求门时，`stratix_mission_cancel` 可以放弃它（转 `cancelled`、留墓碑）。通用的叫停 —— 没挂门、或门已通过的任意非终态任务 —— 仍只在界面，继续挂在 `mission_1796679285548_11`。
