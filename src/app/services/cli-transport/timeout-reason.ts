/**
 * 硬超时兜底巡检的 abort 原因（**单一事实源**，@since task_1797517762540_100 · B-2）。
 *
 * why 单独一个文件（而不是留在 task-service.ts 里）：这个字面量有**两个消费面**——
 *   ① 派单侧（task-service 的兜底巡检）：到点未结算时用它 abort 执行现场；
 *   ② 传输侧（runtime 的 onAbort）：读 `signal.reason` 认出「这是超时收尸，不是人为取消」。
 * 两边必须认**同一个**字面量（各写一份必然漂移 ⇒ 漂移了墙钟杀又被记成取消）。
 * why 放在 cli-transport 这层：runtime 是 task-service 的**下游**，
 *   让下游定义、上游引用（task-service 转发导出）⇒ 不产生「上游 import 下游」的环。
 *
 * 口径（不许改）：abort 原因**只**表达「硬超时到点仍未结算，兜底巡检强制收尾」这一件事；
 *   人为停止 / 追加指令中止 / 归属移动停止各有各的原因字面量（不在这里）。
 */
export const TASK_TIMEOUT_REAP_REASON = '硬超时到点仍未结算，兜底巡检强制收尾';

/**
 * abort 原因是不是「硬超时兜底巡检收尸」发出的那一条。
 *
 * why 要判**等值**而不是「含 timeout 字样」：abort 原因是人话字符串（停止原因 / 追加指令中止 …），
 *   宽泛匹配会把人为停止误判成超时（那正是本单要消灭的错标）。等值匹配 ⇒ 只有兜底巡检那一条算数。
 *
 * @param reason `AbortSignal.reason` 的原值（可能是字符串、DOMException、undefined …）。
 */
export const isTimeoutReapReason = (reason: unknown): boolean => reason === TASK_TIMEOUT_REAP_REASON;
