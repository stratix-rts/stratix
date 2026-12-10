/**
 * 文件职责：core/labels 统一出口 —— 对外只认这一个文件。
 * 输入/输出：见 vocabulary.ts（受控标签词表的纯函数：解析 / 校验 / 起始词表 / 增删）。
 * 禁止事项：
 *   1. 让上层跨层 import 子文件（app / gateway 只认本出口，否则模块边界形同虚设）；
 *   2. 在本文件写逻辑 —— 出口只做再导出。
 *
 * 分层：vocabulary（纯函数、零 IO）。落盘在 app 层（`src/app/services/persistence/label-store.ts`）。
 *
 * @since 调度代码化 A0
 */

export * from './vocabulary';
