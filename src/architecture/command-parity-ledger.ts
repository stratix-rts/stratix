/**
 * 文件职责：界面命令 ↔ MCP 工具的**对等账本**（mission_1796653799586_19 K1）。
 *   HudCommand 的每个 type 在这里恰好登记一次：
 *     COVERED  —— MCP 工具面有对应派发（源码里有 `{ type: '<命令>' }` 字面量，或 `tool` 点名的工具真实存在）；
 *     UI_ONLY  —— 只给界面用，`reason` 必须写清为什么 agent 不需要 / 不该有；
 *     GAP      —— 界面能做、agent 经 MCP 做不了，`followUp` 挂补齐它的编组任务。
 *   账本的裁决由人（父会话 / owner）做；测试只保证账实相符：
 *   源码里新出现某命令的派发而账本没写 COVERED、或 COVERED 的命令其实没有 MCP 对应，测试就红。
 *   禁止事项：不在这里放无条件豁免；GAP 不许没有后续单。
 */

export type ParityStatus = 'COVERED' | 'UI_ONLY' | 'GAP';

export interface ParityEntry {
  readonly command: string;
  readonly status: ParityStatus;
  /** COVERED 时点名对应的 MCP 工具名（stratix_*）；没有就不填。 */
  readonly tool?: string;
  /** UI_ONLY / GAP 必填：一句话写清为什么。 */
  readonly reason?: string;
  /** GAP 必填：负责补齐它的编组任务 id。 */
  readonly followUp?: string;
}

const GAP_FOLLOW_UP = 'mission_1796679285548_11';

export const COMMAND_PARITY_LEDGER: readonly ParityEntry[] = [
  // —— COVERED（26）：MCP 工具面有对应派发 ——
  { command: 'mission.create', status: 'COVERED', tool: 'stratix_mission_create' },
  { command: 'mission.assign', status: 'COVERED', tool: 'stratix_mission_create' },
  { command: 'mission.confirm', status: 'COVERED', tool: 'stratix_mission_confirm' },
  { command: 'mission.remove', status: 'COVERED', tool: 'stratix_mission_cancel' },
  { command: 'mission.cancel', status: 'COVERED', tool: 'stratix_mission_halt', reason: '通用叫停（任意非终态 → cancelled，留墓碑）由 stratix_mission_halt 提供（mission_1796679285548_11）；stratix_mission_cancel 的「撤掉」路径与两条窄口（需求门放弃出口 / 挂载结清释放口）派的是同一条 mission.cancel。' },
  { command: 'mission.checkpoint', status: 'COVERED', tool: 'stratix_mission_checkpoint' },
  { command: 'mission.decompose', status: 'COVERED', tool: 'stratix_mission_decompose' },
  { command: 'mission.complete', status: 'COVERED', tool: 'stratix_mission_complete' },
  { command: 'mission.withdraw-confirm', status: 'COVERED', tool: 'stratix_mission_withdraw' },
  { command: 'character.create', status: 'COVERED', tool: 'stratix_character_create' },
  { command: 'character.delete', status: 'COVERED', tool: 'stratix_character_delete' },
  { command: 'character.name.update', status: 'COVERED', tool: 'stratix_character_edit' },
  { command: 'character.persona.update', status: 'COVERED', tool: 'stratix_character_edit' },
  { command: 'character.model.update', status: 'COVERED', tool: 'stratix_character_edit' },
  { command: 'character.contextEnabled.update', status: 'COVERED', tool: 'stratix_character_edit' },
  { command: 'task.assign', status: 'COVERED', tool: 'stratix_task_assign' },
  { command: 'task.cancel', status: 'COVERED', tool: 'stratix_task_cancel' },
  { command: 'task.steer', status: 'COVERED', tool: 'stratix_task_steer' },
  { command: 'task.approve', status: 'COVERED', tool: 'stratix_task_approve' },
  { command: 'task.reject', status: 'COVERED', tool: 'stratix_task_reject' },
  { command: 'camera.overview', status: 'COVERED', tool: 'stratix_camera_enter_overview' },
  { command: 'camera.exit-overview', status: 'COVERED', tool: 'stratix_camera_exit_overview' },
  { command: 'camera.center', status: 'COVERED', tool: 'stratix_camera_center' },
  { command: 'unit.focus', status: 'COVERED', tool: 'stratix_camera_focus_unit' },
  { command: 'session.interrupt', status: 'COVERED', tool: 'stratix_session_interrupt' },
  { command: 'session.resume', status: 'COVERED', tool: 'stratix_session_resume' },
  { command: 'session.fork', status: 'COVERED', tool: 'stratix_session_fork' },
  // —— UI_ONLY（16）：只给界面用 ——
  { command: 'ui.navigate', status: 'UI_ONLY', reason: '纯视图态：切 HUD 子屏，agent 没有屏可导航。' },
  { command: 'theme.set', status: 'UI_ONLY', reason: '本地外观偏好，不改变任何世界状态。' },
  { command: 'hud.layer.set', status: 'UI_ONLY', reason: 'HUD 图层显隐，纯表现层。' },
  { command: 'hud.layer.hold', status: 'UI_ONLY', reason: 'HUD 图层临时保持，纯表现层。' },
  // @since v3.47（task_1797248631889_28）设置屏语言域：显示语言偏好，与 theme.set 同一口径。
  { command: 'settings.locale', status: 'UI_ONLY', reason: '语言偏好：切换界面文案的显示语言，不改变任何世界状态。' },
  { command: 'selection.reset', status: 'UI_ONLY', reason: '清空框选是单位选择的视图态，本身不改世界。' },
  { command: 'link.open', status: 'UI_ONLY', reason: '打开外部会话连接要人在界面完成配对与授权。' },
  { command: 'link.resume', status: 'UI_ONLY', reason: '恢复外部会话连接由人发起（涉及人的会话）。' },
  { command: 'link.reconnect', status: 'UI_ONLY', reason: '重连外部会话连接由人发起（涉及人的会话）。' },
  { command: 'link.close', status: 'UI_ONLY', reason: '关闭外部会话连接由人发起（涉及人的会话）。' },
  { command: 'cache.clear', status: 'UI_ONLY', reason: '本地缓存清理，不对应任何 agent 目标。' },
  { command: 'camera.shake', status: 'UI_ONLY', reason: '镜头震动是瞬态表现，不进 WorldState。' },
  { command: 'focus.unit', status: 'UI_ONLY', reason: '单位描边与引导弧线是瞬态联动表现。' },
  { command: 'camera.director', status: 'UI_ONLY', reason: '导演模式是演示用的镜头编排开关。' },
  { command: 'project.enter', status: 'UI_ONLY', reason: 'MCP 不持有「当前项目」视图态，各工具显式传 instance。' },
  { command: 'project.exit', status: 'UI_ONLY', reason: 'MCP 不持有「当前项目」视图态，各工具显式传 instance。' },
  { command: 'chat.send', status: 'UI_ONLY', reason: '发往外部会话（link）的消息由人在界面发起；agent 对外发送需 owner 明确授权，未开放。' },
  // —— GAP（6）：界面能做、agent 经 MCP 做不了 ——
  { command: 'unit.move', status: 'GAP', reason: '移动单位的世界位置，MCP 无工具。', followUp: GAP_FOLLOW_UP },
  { command: 'unit.group.assign', status: 'GAP', reason: '把单位编入编组，MCP 无工具。', followUp: GAP_FOLLOW_UP },
  { command: 'unit.group.recall', status: 'GAP', reason: '把编组召回，MCP 无工具。', followUp: GAP_FOLLOW_UP },
  { command: 'unit.select', status: 'GAP', reason: '选择单位（unit.move 的输入），MCP 无工具。', followUp: GAP_FOLLOW_UP },
  { command: 'pipeline.start', status: 'GAP', reason: '启动一条流水线，MCP 无工具。', followUp: GAP_FOLLOW_UP },
  { command: 'character.appearance.update', status: 'GAP', reason: '改角色外观；stratix_character_edit 不含外观。', followUp: GAP_FOLLOW_UP },
];
