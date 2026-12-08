/**
 * 文件职责：把 core 的命令拒绝事实翻译成缺口账本的入账事件（surface = hud）。
 * 输入：CoreCommandRejection（core 的命令类型 + 拒绝码 + 目标 id + 活跃实例）。
 * 输出：GapRejectionInput（账本侧再脱敏落盘）。
 * 禁止事项：
 *   1. 在这里落盘 —— 只做翻译；
 *   2. 把 core 的码改写成别的意思 —— 能对上 MCP 附录 A 的用附录 A 的码，对不上的原样保留；
 *   3. 放正文 —— 只带目标 id。
 */

import type { CoreCommandRejection } from '../../core/command-rejection';

import type { GapRejectionInput } from './gap-ledger';

/** core 独有、MCP 附录 A 里没有对应码的拒绝码 —— 原样进账本（信息不丢）。 */
const VERBATIM_CODES: ReadonlySet<string> = new Set([
  'illegal-transition',
  'dependencies-unmet',
  'children-incomplete',
  'decompose-rejected',
  // 关单被需求门拦下（core/mission/manager.ts 的 completionGuard 拒绝码，mission_1796617749310_16 R2 落的）；
  // 逐字进账本（mission_1796698998842_32 R1）—— 此前落在下面的兜底上，被记成 illegal_transition。
  'requirement-gate-not-passed',
]);

/** core 拒绝码 → 账本错误码。 */
export function gapCodeOfCoreRejection(command: string, code: string): string {
  if (command.startsWith('mission.')) {
    if (code === 'not-found') return 'mission_not_found';
    if (code === 'limit-exceeded') return 'mission_capacity_exceeded';
    if (code === 'empty-title' || code === 'empty-note') return 'invalid_arguments';
    return VERBATIM_CODES.has(code) ? code : 'illegal_transition';
  }
  if (command === 'task.assign') {
    if (code === 'not-found') return 'unknown_character';
    if (code === 'limit-exceeded') return 'task_capacity_exceeded';
    if (code === 'driver-rejected') return 'driver_not_active';
    return 'invalid_arguments';
  }
  if (code === 'not-found') return 'task_not_found';
  if (code === 'not-queued') return 'task_not_cancellable';
  return 'illegal_transition';
}

/** core 的拒绝事实 → 账本入账事件（surface = hud）。 */
export function gapRejectionOfCore(rejection: CoreCommandRejection): GapRejectionInput {
  const args: Record<string, string> = {};
  const { command, targetId } = rejection;
  if (targetId !== null) {
    if (command.startsWith('mission.')) args.mission_id = targetId;
    else if (command === 'task.assign') args.character_id = targetId;
    else args.task_id = targetId;
  }
  return {
    surface: 'hud',
    tool: command,
    code: gapCodeOfCoreRejection(command, rejection.code),
    instanceId: rejection.instanceId,
    args,
  };
}
