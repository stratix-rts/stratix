/**
 * 文件职责：core/needs-you 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 needs-you-summary.ts（「需要你」收件箱的纯读投影 + 入参 / 出参形状）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（hud/world/gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：needs-you-summary（纯函数、零 IO）。本模块不订阅总线、不写 store：调用方把真实实体映射成
 * NeedsYouInput 后调 buildNeedsYouSummary，拿回一份快照。
 *
 * @since task_1796774501137_4
 */

export * from './needs-you-summary';
