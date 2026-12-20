/**
 * 文件职责：core/dispatch-policy 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见各子模块（types 形状 / defaults 缺省 / validate 校验 / diff 差异清单）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（app / gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出（internal.ts 是模块内部手脚，不从这里出）。
 *
 * 分层：types（形状与词表）→ defaults（空池的最小合法策略）→ validate（校验与规范化）→ diff（变更清单）
 *   → mission-wip（在制上限怎么读）→ pull-reserve（拉取保留槽怎么读）→ usage-class（池用途怎么读）。
 * 全是纯函数、零 IO：落盘、审计与坏文件降级在 app 层（app/services/dispatch-policy-service.ts）。
 * 本切片只做配置对象、校验、落盘、工具与审计；消费它的调度泵在后续切片。
 */

export * from './types';
export * from './defaults';
export * from './validate';
export * from './diff';
export * from './mission-wip';
export * from './pull-reserve';
export * from './usage-class';
