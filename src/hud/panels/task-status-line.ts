/**
 * 文件职责：**任务状态行的终态保真投影**（纯函数，零 DOM、零 IO）——
 *   看板卡与 agent list 的状态行都从这里取材，保证两条读面**同一份口径**。
 *
 * ============ 为什么需要这一层（@since task_1797645446676_17）============
 *   症状：任务早已落终态（`completed` / `failed`），状态行却一直显示「等待 / 进行中」——
 *   遮蔽它的是**残留的孤儿 shell**（worker 在跑时拉起、任务收尾后仍不退出的进程）。
 *   根因是「相位」与「活动」被混为一谈：实现若拿「还有进程在跑」去推断相位，
 *   终态就会被活动假象吃掉。
 *
 * ============ 本模块的规矩（一句话）============
 *   **相位只由权威 status 决定；活动读数只进附注，永不改写相位。**
 *
 *   - `terminal` 只看 status（终态集合见 {@link TERMINAL_TASK_STATUSES}）；
 *   - `baseLabel` 是调用方词表给出的相位标签（本模块**不另抄一份**标签表）；
 *   - 残留活动（孤儿 shell）只产出一条附注（note），拼在标签后面 —— 不替换、不降级。
 *
 * 禁止事项：
 *   1. 在这里改任务相位 —— 相位裁决归 core 状态机（core 零 IO 铁律）；
 *   2. 在这里另抄一份相位标签表 —— 标签由各自的词表给出（看板 TASK_BOARD_STATUS_LABELS /
 *      agent list TASK_STATUS_LABELS），本模块只拼装；
 *   3. 让活动读数参与相位判定 —— 那正是本模块要消灭的那条路。
 *
 * @since task_1797645446676_17
 */

import type { ShellActivityAnnotation } from '../../app/services/task-shell-ledger';
import type { TaskStatus } from '../../core/types';

/**
 * 终态相位集合（单一事实源）。
 *
 * why 是这一份而不是各处各判：`completed` / `failed` / `cancelled` 在看板列、agent list
 * 队列、顶栏「当前任务」三处都要用同一份「是不是终态」的判据。
 */
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'];

/** 该相位是不是终态。 */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

/** 状态行的输入。 */
export interface TaskStatusLineInput {
  /** 权威相位（真相源：结果信封的 status / WorldState 任务行的 status）。 */
  readonly status: TaskStatus;
  /** 相位标签（由调用方的词表给出 —— 本模块不另抄一份）。 */
  readonly label: string;
  /**
   * 残留活动读数（孤儿 shell 的结算结论；缺省 = 无附注）。
   *
   * why 单独给：这就是「回退成 waiting」的诱惑来源 —— 实现若拿它推断相位，终态就被遮蔽。
   * 本模块的规矩：**它只进附注**。
   */
  readonly shells?: ShellActivityAnnotation | null;
}

/** 状态行的产出。 */
export interface TaskStatusLine {
  /** 最终显示文案（相位标签 + 附注）。 */
  readonly label: string;
  /** 不带附注的相位标签（断言与二次拼装用）。 */
  readonly baseLabel: string;
  /** 是不是终态（**只**由 status 决定 —— 活动读数改不了它）。 */
  readonly terminal: boolean;
  /** 附注（没有 ⇒ null）。 */
  readonly note: string | null;
}

/**
 * 算一条状态行。
 *
 * @since task_1797645446676_17
 */
export function resolveTaskStatusLine(input: TaskStatusLineInput): TaskStatusLine {
  const terminal = isTerminalTaskStatus(input.status);
  const shells = input.shells ?? null;
  const note = shellNote(shells);
  return {
    baseLabel: input.label,
    label: note === null ? input.label : `${input.label} · ${note}`,
    terminal,
    note,
  };
}

/**
 * 残留活动的附注文案。
 *
 * - 有「非任务活动」⇒ 说清有几条**没被收掉**（显式标注 ≠ 假装收干净）；
 * - 只有回收成功的 ⇒ 说清收掉了几条残留进程。
 *
 * why 两句分开写：混成一句「残留 2」会让人分不清「收掉了」还是「没收掉」——
 * 那正是这次要消灭的歧义。
 */
function shellNote(shells: ShellActivityAnnotation | null): string | null {
  if (shells === null) return null;
  if (shells.nonTaskActivity > 0) return `非任务活动 ×${shells.nonTaskActivity}`;
  if (shells.reclaimed > 0) return `已回收残留进程 ×${shells.reclaimed}`;
  return null;
}
