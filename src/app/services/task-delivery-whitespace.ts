/**
 * 文件职责：**G2 内置空白门禁（`git diff --check`）判红时的失败文案补充**。
 *
 * ============ 缺口事实（本单存在的理由）============
 * m6 两轮（task_1797991377519_5 failed → task_1797992696814_8 返修才过）都因交付报告
 *   末尾多一个换行 ⇒ `git diff --check` 判「new blank line at EOF」⇒ G2 内置空白检查
 *   （交付审计里的记录 kind = 'builtin-whitespace'）判红 ⇒ 整单 verification_failed ⇒
 *   编组任务连坐 cancelled。失败文案此前只有一句
 *   「交付验证失败：git diff --check <base>..HEAD (exit=2, timedOut=false)」
 *   —— **零 EOF 提示** ⇒ worker 读不出「文件末尾多了一个空行」这层人话，
 *   只能自己去翻审计才知道红在哪（m6 两轮都栽在这一层）。
 *
 * ============ 本模块的口径 ============
 *   ① 纯文案、纯函数、零 IO：只读交付审计里的验证记录，**不改任何判定**；
 *   ② 只在**内置空白门禁判红**时补提示；别的失败（合同命令红、写范围越界、体积超限…）一字不动；
 *   ③ 门禁判定逻辑、失败分类码、prompt 结构键名零改动（形状不变纪律）。
 *
 * why 独立成纯模块（不塞进 task-delivery.ts 门面）：门面是**纯 re-export**；
 *   这里的东西要同时被 task-delivery-node（写 kind 标签）与 task-service（拼失败文案）共用，
 *   而 task-delivery-node 已经 import 门面 ⇒ 再让门面 import task-delivery-node 就成环。
 *   独立纯模块两边都能引，且不碰 Node 内建。
 *
 * @since task_1797995120832_14（mission_1797993515024_19）
 */

import type { TaskDeliveryReview, TaskDeliveryVerificationRecord } from '@stratix-rts/task-engine';

import { taskDeliveryFailureText } from './task-delivery';

/**
 * G2 内置空白检查在交付审计里的记录标签。
 *
 * why 提成常量（不各写各的字面量）：这个标签同时被「写记录的 task-delivery-node」与
 *   「读记录的失败文案」使用；两处各写一份字面量，漂了就是**静默漏提示**（提示不出现，
 *   没有报错、没有红灯）。此处用 `typeof` 让类型也跟着走，漂不了。
 */
export const BUILTIN_WHITESPACE_KIND = 'builtin-whitespace';

/**
 * 内置空白门禁判红时补给人读的一句话（@since task_1797995120832_14）。
 *
 * 措辞按 SPEC 点名：交付文件末尾不留空行 ⇒ builtin-whitespace 会抓 new blank line at EOF。
 * 这句话是**唯一**新增的提示，不带任何新判定 —— 它只解释「红在哪」，不改「红不红」。
 */
export const BUILTIN_WHITESPACE_FAILURE_HINT =
  '交付文件末尾不留空行：builtin-whitespace 会抓 new blank line at EOF（文件末尾多一个空行就判红）';

/**
 * 内置空白门禁判红 ⇒ 给一句 EOF 提示；其余情形 ⇒ null（调用方据此一个字都不加）。
 *
 * 判据：交付审计的验证记录里，带 `kind: 'builtin-whitespace'` 且**判红**
 *   （exitCode ≠ 0 或超时）的那一条。
 *
 * why 参数类型带 `kind?`：packages/task-engine 的 `TaskDeliveryVerificationRecord` 不带 kind
 *   （kind 是 app 侧本地扩展，见 task-delivery-node.ts）⇒ 这里把 app 侧的扩展显式写进参数类型，
 *   读它不需要断言（与 task-result-node.ts 读同一字段的口径逐字同源）。
 *
 * why 不看 `rerun`：内置空白检查是**确定性命令**，不参与偶发红复跑
 *   （见 task-delivery-node.ts 的复跑口径注释）⇒ 它的判红口径就是 exitCode ≠ 0 或超时。
 */
export function formatBuiltinWhitespaceFailureHint(
  verification: readonly (TaskDeliveryVerificationRecord & { readonly kind?: string })[],
): string | null {
  const red = verification.some((record) =>
    record.kind === BUILTIN_WHITESPACE_KIND
    && (record.exitCode !== 0 || record.timedOut));
  return red ? BUILTIN_WHITESPACE_FAILURE_HINT : null;
}

/**
 * 交付失败文案（人读）= 引擎那份 `taskDeliveryFailureText` + 内置空白门禁判红时的 EOF 提示。
 *
 * why 挂在 app 侧这一层、不改引擎那份：packages/task-engine 不在本单写范围；
 *   引擎那份逐字不动 ⇒ 既有断言与既有行为零漂移，只有「判红时多一句提示」。
 */
export function taskDeliveryFailureTextWithHints(review: TaskDeliveryReview): string {
  const base = taskDeliveryFailureText(review);
  const hint = formatBuiltinWhitespaceFailureHint(review.audit.verification);
  return hint ? `${base}；${hint}` : base;
}
