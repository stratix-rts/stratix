/**
 * 文件职责：core/dispatch 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 match.ts（一条任务能不能派给这个 worker、派给谁更合适）与 pump.ts（一拍的决策：
 *   唤醒计划、池的退避 / 半开、leader 租约的判法）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（app / gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：match（纯函数）→ pump（纯函数，调 match）→ 服务与 IO 在 app 层
 *   （`src/app/services/dispatch-pump-service.ts`：定时器、签票、唤醒端口、租约文件）。
 *
 * @since SAC B05（调度泵）。
 */

export * from './delivery-contract';
export * from './extra-repo-audit';
export * from './fanout-gate';
export * from './match';
export * from './pump';
export * from './session-reuse';
export * from './target-repo';
