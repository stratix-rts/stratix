/**
 * Atlas 的 SQLite 只读数据源（task_170）。
 *
 * 与 instance-loader-node 的「恢复读口」刻意分开：这里不做 roster 物化、不把孤儿
 * running 任务改写成 failed、不建表/迁移，也不写 store。任何缺失表或读取故障都抛出，
 * 由 AtlasProjectionService 转成对应实例的 serviceError，而不是悄悄写库修复。
 */

import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { toCharacterUnit } from '../../../core/character';
import type { AtlasInstanceEntities } from '../../../core/project/atlas-projection';
import {
  MAX_SESSIONS,
  MAX_TASKS,
  type CharacterTask,
  type CharacterView,
  type ProjectInstanceId,
  type UnitView,
} from '../../../core/types';
import type { AtlasInstanceSourceSnapshot, AtlasProjectionSource } from '../atlas-projection-service';

import { recordToCharacterView } from './character-record';
import { loadCharacters, type SqliteDatabaseLike } from './game-save-dao';
import { toCharacterTask, toSessionRecord } from './instance-loader-node';
import { readSessionRecords } from './session-dao';
import { TASK_HISTORY_LOAD_LIMIT } from './task-record';
import { loadRecentTasks } from './task-record-dao';

export interface SqliteAtlasProjectionSourceOptions {
  readonly taskWindow?: number;
  /** 未读数由通知读模型按实例供给；现有库没有已读游标时缺省为 0。 */
  readonly unreadNotificationCount?: (instanceId: ProjectInstanceId) => number;
}

export function createSqliteAtlasProjectionSource(
  db: SqliteDatabaseLike,
  options: SqliteAtlasProjectionSourceOptions = {}
): AtlasProjectionSource {
  const taskWindow = options.taskWindow ?? TASK_HISTORY_LOAD_LIMIT;

  return {
    read: async (instanceId: ProjectInstanceId): Promise<AtlasInstanceSourceSnapshot> => {
      const characters: CharacterView[] = [];
      for (const record of loadCharacters(db, { instanceId })) {
        if (characters.length >= MAX_CHARACTERS_PER_INSTANCE) break;
        const view = recordToCharacterView(record);
        if (view) characters.push({ ...view, instanceId });
      }

      const units: UnitView[] = characters.map((character) => ({
        ...toCharacterUnit(character),
        instanceId,
      }));
      const tasks: CharacterTask[] = [];
      for (const character of characters) {
        for (const record of loadRecentTasks(db, character.id, taskWindow, { instanceId })) {
          if (tasks.length >= MAX_TASKS) break;
          tasks.push({ ...toCharacterTask(record), instanceId });
        }
        if (tasks.length >= MAX_TASKS) break;
      }
      const sessions = readSessionRecords(db, {
        limit: MAX_SESSIONS,
        instanceId,
      }).map((session) => ({ ...toSessionRecord(session), instanceId }));
      const entities: AtlasInstanceEntities = { units, tasks, sessions };

      return {
        entities,
        unreadNotificationCount: options.unreadNotificationCount?.(instanceId) ?? 0,
      };
    },
  };
}
