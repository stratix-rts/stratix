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
  'mission.remove',
  'mission.checkpoint',
  'character.persona.update',
  'character.appearance.update',
  'character.contextEnabled.update',
  'character.name.update',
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
