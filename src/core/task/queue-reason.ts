/**
 * 文件职责：**排队原因判据的 core 侧薄适配**（@since task-engine-extract-s1）——
 *   判据本体已迁入 @stratix-rts/task-engine（packages/task-engine/src/queue-reason.ts，逐字迁移）。
 * 输入 / 输出：与迁移前逐字相同（本文件不含任何判据逻辑，只做再导出与转发）。
 * 禁止事项：
 *   1. 在 core 侧**另写一份判据** —— 出队守门（app/services/task-service.ts 的任务泵）与读口投影
 *      （app/services/task-result-node.ts 的 project()）共用包内这一份：
 *      两边各判一次必然漂移（守门说「角色忙」、读口说「未知」⇒ 副驾只能靠猜）；
 *   2. 改判据语义 —— 迁包只搬家，不改口径。
 *
 * why 这里留一个转发函数（而不是整份 `export { … } from '@stratix-rts/task-engine'`）：
 *   app 层的契约守卫用例（src/app/__tests__/task-queue-reason.test.ts ⑤）按**源码文本**钉住
 *   「判据只有一处定义」—— src/ 下只有 core/task/queue-reason.ts 声明 taskQueueReasonOf。
 *   本文件保留同名转发函数（无逻辑，只调包内那一份），守卫用例逐字不变地继续成立。
 *
 * 消费方 import 路径不变（仍从本文件取），行为逐字不变。
 *
 * @since task_1797177269497_6（排队任务可解释：queueReason 与 blockingTaskId 投影）。
 * @since task-engine-extract-s1 判据迁入 @stratix-rts/task-engine，core 侧留薄适配。
 */

import { taskQueueReasonOf as taskQueueReasonOfInEngine } from '@stratix-rts/task-engine';
import type { TaskQueueReasonInput, TaskQueueReasonResult } from '@stratix-rts/task-engine';

export {
  QUEUE_REASON_UNKNOWN_THRESHOLD_MS,
} from '@stratix-rts/task-engine';
export type {
  TaskQueueReason,
  TaskQueueReasonInput,
  TaskQueueReasonResult,
  TaskQueueSubject,
} from '@stratix-rts/task-engine';

/**
 * 排队原因判定（转发到 @stratix-rts/task-engine 的那一份 —— 本文件不持有判据）。
 *
 * @param input 判据输入（事实由调用方给，判据不读时钟、不读 IO）。
 * @returns 排队原因与归因细节（reason 为 null = 暂无可归因的阻塞源）。
 */
export function taskQueueReasonOf(input: TaskQueueReasonInput): TaskQueueReasonResult {
  return taskQueueReasonOfInEngine(input);
}
