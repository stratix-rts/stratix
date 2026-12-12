import { DEFAULT_INSTANCE_ID } from '../../core/types';

import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import { toCharacterTaskWithRestartResume } from './persistence/instance-loader-node';
import type { PersistedTaskRecord } from './persistence/task-record-dao';
import type { TaskService } from './task-service';

export interface ResumePumpHandoffDeps {
  readonly db: SqliteDatabaseLike;
  readonly getTaskService: () => Pick<TaskService, 'requeueTask'> | null | undefined;
}

/** 把对账的落库行连同 restartResume 标记交给既有任务泵。 */
export function createResumePumpHandoff(
  deps: ResumePumpHandoffDeps
): (record: PersistedTaskRecord) => void {
  return (record) => {
    const taskService = deps.getTaskService();
    if (!taskService) throw new Error('任务执行环尚未装配，待续任务未交接');
    taskService.requeueTask({
      ...toCharacterTaskWithRestartResume(record, deps.db),
      instanceId: record.instanceId ?? DEFAULT_INSTANCE_ID,
    });
  };
}
