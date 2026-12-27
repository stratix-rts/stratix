/**
 * 文件职责：**薄 shim**（@since task-engine-extract-s2）—— 拉取式任务的唤醒票与内存票台。
 *
 *   实现已原样迁入 @stratix-rts/task-engine（packages/task-engine/src/wake-ticket.ts）；
 *   本文件只做**再导出**：对外导出面（名字 / 类型 / 取值）逐字不变，
 *   消费方（app 层派发泵 / MCP 工具）的 import 路径一行未改。
 *   原文件的口径（一次性 / 幂等 / 换过任务的票留档 / 首选任务软预留 / 上限回收）逐字保留在包内。
 */

export {
  DEFAULT_WAKE_TICKET_TTL_MS,
  MAX_RETIRED_WAKE_TICKETS,
  MAX_WAKE_TICKETS,
  MAX_WAKE_TICKET_HINTS,
  WAKE_TICKET_HOLD_MS,
  createWakeTicketTable,
} from '@stratix-rts/task-engine';
export type {
  IssuedWakeTicket,
  WakeTicketHold,
  WakeTicketRecord,
  WakeTicketTable,
  WakeTicketTableOptions,
} from '@stratix-rts/task-engine';
