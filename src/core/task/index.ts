/**
 * 文件职责：core/task 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 machine.ts（纯状态机）与 manager.ts（store 投影 + 生命周期事件）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（hud/world/app 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：machine（纯函数，判相位）→ manager（写 store + 发 task.* 事件 + 上报 Notice）。
 * transport 执行**不在 core**（零 IO 铁律）：app 层 task-service 订阅 task.queued 出队执行，
 * 经 start/complete/fail 三个口子回报相位。
 *
 * @since v3.16（task_037）。
 */

export * from './machine';
export * from './manager';
export * from './driver';
// @since v3.27（task_051）：多 agent 流水线纯模型（编排执行在 app 层 pipeline-service，
// core 只出模板渲染 / 承接人解析 / 规格校验与 runtime 端口形状 —— 见 pipeline.ts 文件头）。
export * from './pipeline';
// @since SAC A1：拉取式任务的认领裁决（claim.ts，纯函数）与唤醒票内存票台（wake-ticket.ts）。
export * from './claim';
export * from './wake-ticket';
// @since SAC B04：拉取式任务的结局裁决（worker-result.ts，纯函数）—— 持有校验 / 回合结束不算交付 / 下一份 pipeline。
export * from './worker-result';
// @since task_1797177269497_6：排队原因的唯一判据（queue-reason.ts，纯函数）—— 出队守门与读口投影共用这一份。
export * from './queue-reason';
// @since AGENT-COMPAT §8 P1-1（task_1797533242832_13）：run-scoped tool policy / MCP grant 的
//   推导与票台（run-policy.ts，纯函数 + 纯内存票台）—— 合同 → 最小工具面，run 结束即失效。
export * from './run-policy';
