/**
 * 文件职责：core/capability 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 types.ts（契约）、tier.ts（判档 / 调档）、modality.ts（模态具备 / 可用）、
 *   match.ts（档位够不够 / 模态缺口）、registry.ts（键 / 记录校验 / 查找）、
 *   pool-routing.ts（角色 ⇒ 池的路由解析）、patch.ts（改声明部分）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（app / gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：types（契约）→ tier / modality / registry（纯函数：零 IO）→ pool-routing（路由解析）
 *   → match（可领的纯数据条件）→ patch（改声明）。落盘在 app 层（`src/app/services/persistence/capability-store.ts`）。
 *
 * @since 调度代码化 A0
 */

export * from './types';
export * from './tier';
export * from './modality';
export * from './registry';
export * from './pool-routing';
export * from './match';
export * from './patch';
