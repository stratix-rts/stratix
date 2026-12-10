/**
 * 文件职责：标签词表两个端口的**生产实现**（调度代码化 A0 × A1 接线；wave-a 评审收修 A0-1 / A0-2 / INT-1）——
 *   ① `labelValidator`：`stratix_task_enqueue` 的 kind / requires / excludes 在不在受控词表里；
 *   ② `countLabelReferences`：`stratix_label_define` 移除标签前查「还有多少任务、多少画像在用它」。
 * 组合根（stratix-gateway/index.ts）用这两个工厂把端口挂到 `McpHost` 上；公共端点与副驾端点各挂一份闭包，
 *   读的是同一份词表文件 / 同一份登记表 / 同一份世界态。
 *
 * 输入：词表存储（LabelStore）、能力登记表存储（CapabilityStore）、世界态持有者（CoreStore）。
 * 输出：两个纯查询函数（不抛给调用方以外的地方、不写任何东西）。
 *
 * 口径：
 *   - 校验口**每次都读盘**（store 每次调用返回新对象）：词表改了立即生效，与「改了立即生效、不用重启」
 *     （stratix_label_define 的承诺）一致。why 不缓存：入队一次最多问 1 + 3×32 个标签，词表文件只有几 KB，
 *     缓存失效一旦写错就是「改了词表不生效」，比多读几次小文件贵得多；
 *   - 任务引用 = 世界态里**任何相位**的任务，`kind:<labels.kind>` 等于它、或 requires / excludes 含它。
 *     why 连历史任务与 excludes 也算：移除一个还被任务单引用的标签，那张任务单的筛选条件就永久失效了
 *       （匹配时查不到这个标签 = 视同没这个条件），历史记录也不再自洽；宁可让人先改任务单。
 *     世界态的任务列表有上限（store 的 MAX_TASKS），超出上限被挤掉的旧任务不计；
 *   - 画像引用 = 能力登记表里 labels 含它的记录数。
 *   - 读不出来时的降级与 store 一致：词表文件坏了 ⇒ store 回起始词表（于是只剩起始标签算「在词表里」）。
 *
 * 禁止事项：
 *   1. 不在这里写词表 / 登记表 —— 写只走 stratix_label_define / stratix_worker_profile_set；
 *   2. 不认识传输 —— 只返回布尔与两个计数，不拼文案（文案在工具层）；
 *   3. 不做模糊匹配 —— 标签是完整字符串比较（<命名空间>:<名字>）。
 */

import type { CapabilityStore } from '../../app/services/persistence/capability-store';
import type { LabelStore } from '../../app/services/persistence/label-store';
import { hasLabel, type LabelReferenceCount } from '../../core/labels';
import type { CoreStore } from '../../core/store';

/** 造 `host.labelValidator`：标签在受控词表里回 true，不在回 false。 */
export function createLabelValidator(labelStore: LabelStore): (label: string) => boolean {
  return (label: string): boolean => hasLabel(labelStore.load(), label);
}

/**
 * 这张任务单引用到的全部**完整标签**（`kind:<名字>` + requires + excludes），供「有没有在用」逐个比对。
 * why kind 要补前缀：任务单上的 `labels.kind` 是裸名字（如 `tests`），词表里它是 `kind:tests`
 *   （入队校验也是拿 `kind:<名字>` 去问词表的）—— 不补前缀就数不到任何一张任务单。
 */
function taskLabelReferences(task: {
  readonly labels?: { readonly kind: string; readonly requires?: readonly string[]; readonly excludes?: readonly string[] };
}): readonly string[] {
  const labels = task.labels;
  if (!labels) return [];
  return [`kind:${labels.kind}`, ...(labels.requires ?? []), ...(labels.excludes ?? [])];
}

/** 造 `host.countLabelReferences`：带这个标签的任务数与画像数。 */
export function createLabelReferenceCounter(deps: {
  readonly store: CoreStore;
  readonly capabilityStore: CapabilityStore;
}): (label: string) => LabelReferenceCount {
  return (label: string): LabelReferenceCount => {
    const tasks = (deps.store.getState().tasks ?? []).filter((task) => taskLabelReferences(task).includes(label)).length;
    const profiles = deps.capabilityStore.load().records.filter((record) => record.labels.includes(label)).length;
    return { tasks, profiles };
  };
}
