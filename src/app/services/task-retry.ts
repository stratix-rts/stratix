import { emitWorldEvent } from '../../core/bus';
import type { TaskRetryResult } from '../../core/types';

export async function runTaskRetry(
  taskId: string,
  additionalAttempts: number,
  confirm: () => Promise<TaskRetryResult | null>,
): Promise<void> {
  try {
    const result = await confirm();
    if (!result || result.taskId !== taskId) throw new Error('未找到这条任务的评估-优化自循环');
    emitWorldEvent({ type: 'task.retry.succeeded', result });
  } catch (error) {
    emitWorldEvent({
      type: 'task.retry.failed',
      taskId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
