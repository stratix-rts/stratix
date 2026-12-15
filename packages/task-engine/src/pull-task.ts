/**
 * 文件职责：**拉取式任务的判据**（@since task-engine-extract-s1）——
 *   「这条任务是不是拉取式（pull）」的唯一一处判据。
 * 输入：只带 `source` 字段的任务（结构化子集 —— core 任务与账本任务行都满足）。
 * 输出：布尔（true = pull；缺省 source = push，旧数据按派单式）。
 * 禁止事项：
 *   1. IO / 时钟 —— 纯比较（core 零 IO 铁律，LAW-2）；
 *   2. 改语义 —— 缺省 source 一律当派单式（与 core/task/claim.ts 的同名判据逐字一致）。
 *
 * @since task-engine-extract-s1（自 core/task/claim.ts 原样迁入本包，供 queue-reason / worker-result 共用）。
 */

import type { CharacterTask } from './types';

/** 是不是拉取式任务（旧数据没有 source ⇒ 派单式）。 */
export function isPullTask(task: Pick<CharacterTask, 'source'>): boolean {
  return task.source === 'pull';
}
