/**
 * 演示模式的业务写命令守门。项目/屏位导航、选择、相机和 HUD 皮肤仍是视图操作；
 * 派单、审批、会话续跑、角色/任务修改等一律拦截。
 */

import type { HudCommand } from '../../core/types';

export const DEMO_READONLY_EVENT = 'stratix:demo-readonly';

const WRITE_COMMANDS: ReadonlySet<HudCommand['type']> = new Set([
  'unit.move',
  'unit.group.assign',
  'mission.assign',
  'mission.confirm',
  'mission.cancel',
  'mission.complete',
  'mission.remove',
  // @since mission_1797317009199_101 确认撤回(confirmed → pending):写相位 —— 演示模式下一律拦截,
  //   与 mission.cancel / mission.remove 同一口径。
  'mission.withdraw-confirm',
  'mission.checkpoint',
  'character.persona.update',
  'character.appearance.update',
  'character.contextEnabled.update',
  'character.name.update',
  // @since task_254_01 角色档案写命令（绑定 / 解绑角色级模型）—— 演示模式下一律拦截，
  //   与 character.name.update / character.delete 同一口径。
  'character.model.update',
  'character.delete',
  'chat.send',
  'link.open',
  'link.resume',
  'link.reconnect',
  'link.close',
  'selection.reset',
  'cache.clear',
  'task.assign',
  'task.cancel',
  'task.approve',
  'task.reject',
  // @since mission_1797008960193_18 S3 运行中追加指令(steer):演示模式下一律拦截
  //   (与 task.assign / task.cancel 同一口径 —— 它会中止当前轮并让任务再跑一轮)。
  'task.steer',
  'pipeline.start',
  'session.interrupt',
  'session.resume',
  'session.fork',
]);

export function isDemoWriteCommand(command: HudCommand): boolean {
  return WRITE_COMMANDS.has(command.type);
}

export function notifyDemoWriteBlocked(command: HudCommand): void {
  const doc = (globalThis as { document?: Document }).document;
  doc?.dispatchEvent(new CustomEvent(DEMO_READONLY_EVENT, {
    detail: { commandType: command.type },
  }));
}
