/**
 * Agent 当前项目归属与归属变更日志（task_173）。
 *
 * 与 N7 的 instance-attribution-migration 刻意分开：这里只改 characters / unit_positions
 * 两行当前归属，绝不改 character_tasks / sessions / session_events / exp_events / 外部会话引用。
 * 每次移动追加一条日志；移回去就是一次新的正向移动，不删除或改写旧日志。
 */

import type { ProjectInstanceId } from '../../../core/types';

import { CHARACTERS_TABLE, UNIT_POSITIONS_TABLE, ensureGameSaveTables, loadCharacters, type PersistedCharacterRecord, type SqliteDatabaseLike } from './game-save-dao';

export const AGENT_ASSIGNMENT_LOG_TABLE = 'agent_assignment_log';

export interface AgentAssignmentLogRecord {
  readonly id: number;
  readonly characterId: string;
  readonly unitId: string;
  readonly sourceInstanceId: ProjectInstanceId | null;
  readonly targetInstanceId: ProjectInstanceId | null;
  readonly forcedStop: boolean;
  readonly stoppedTaskId: string | null;
  readonly createdAt: number;
}

export interface AgentAssignmentMoveInput {
  readonly characterId: string;
  readonly targetInstanceId: ProjectInstanceId | null;
  readonly forcedStop: boolean;
  readonly stoppedTaskId: string | null;
  readonly now: number;
}

export interface AgentAssignmentMoveResult {
  readonly character: PersistedCharacterRecord;
  readonly sourceInstanceId: ProjectInstanceId | null;
  readonly log: AgentAssignmentLogRecord;
}

export type AgentAssignmentPersistenceErrorCode = 'not-found' | 'role-conflict';

export class AgentAssignmentPersistenceError extends Error {
  constructor(readonly code: AgentAssignmentPersistenceErrorCode, message: string) {
    super(message);
    this.name = 'AgentAssignmentPersistenceError';
  }
}

export interface AgentAssignmentStore {
  read(characterId: string): PersistedCharacterRecord | null;
  move(input: AgentAssignmentMoveInput): AgentAssignmentMoveResult;
  listLogs(characterId: string): readonly AgentAssignmentLogRecord[];
}

export function ensureAgentAssignmentLogTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${AGENT_ASSIGNMENT_LOG_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id TEXT NOT NULL,
      unit_id TEXT NOT NULL,
      source_instance_id TEXT,
      target_instance_id TEXT,
      forced_stop INTEGER NOT NULL DEFAULT 0,
      stopped_task_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_assignment_log_character
      ON ${AGENT_ASSIGNMENT_LOG_TABLE}(character_id, id);
  `);
}

function toLog(row: Record<string, unknown>): AgentAssignmentLogRecord {
  return {
    id: Number(row.id),
    characterId: String(row.character_id),
    unitId: String(row.unit_id),
    sourceInstanceId: row.source_instance_id == null ? null : String(row.source_instance_id),
    targetInstanceId: row.target_instance_id == null ? null : String(row.target_instance_id),
    forcedStop: Number(row.forced_stop) === 1,
    stoppedTaskId: row.stopped_task_id == null ? null : String(row.stopped_task_id),
    createdAt: Number(row.created_at),
  };
}

function readCharacter(db: SqliteDatabaseLike, characterId: string): PersistedCharacterRecord | null {
  return loadCharacters(db).find((character) => character.id === characterId) ?? null;
}

function assertTargetRoleAvailable(
  db: SqliteDatabaseLike,
  character: PersistedCharacterRecord,
  targetInstanceId: ProjectInstanceId | null,
): void {
  if (!character.roleId) return;
  const conflict = targetInstanceId === null
    ? db.prepare(`SELECT id FROM ${CHARACTERS_TABLE} WHERE role_id = ? AND instance_id IS NULL AND id <> ? LIMIT 1`)
      .get(character.roleId, character.id)
    : db.prepare(`SELECT id FROM ${CHARACTERS_TABLE} WHERE role_id = ? AND instance_id = ? AND id <> ? LIMIT 1`)
      .get(character.roleId, targetInstanceId, character.id);
  if (conflict) {
    throw new AgentAssignmentPersistenceError(
      'role-conflict',
      `目标项目已有同一 roster 角色（role_id=${character.roleId}），请先处理重复 Agent`,
    );
  }
}

export function createSqliteAgentAssignmentStore(db: SqliteDatabaseLike): AgentAssignmentStore {
  return {
    read(characterId): PersistedCharacterRecord | null {
      ensureGameSaveTables(db);
      return readCharacter(db, characterId);
    },

    move(input): AgentAssignmentMoveResult {
      ensureGameSaveTables(db);
      ensureAgentAssignmentLogTable(db);
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = readCharacter(db, input.characterId);
        if (!current) throw new AgentAssignmentPersistenceError('not-found', 'Agent 不存在或档案已损坏');
        assertTargetRoleAvailable(db, current, input.targetInstanceId);
        const sourceInstanceId = current.instanceId ?? null;
        const unitId = `unit_${input.characterId}`;
        db.prepare(`UPDATE ${CHARACTERS_TABLE} SET instance_id = ?, updated_at = ? WHERE id = ?`)
          .run(input.targetInstanceId, input.now, input.characterId);
        // 没有站位行的 Agent 也允许移动；不编造坐标。
        db.prepare(`UPDATE ${UNIT_POSITIONS_TABLE} SET instance_id = ?, updated_at = ? WHERE character_id = ?`)
          .run(input.targetInstanceId, input.now, input.characterId);
        db.prepare(
          `INSERT INTO ${AGENT_ASSIGNMENT_LOG_TABLE}
             (character_id, unit_id, source_instance_id, target_instance_id, forced_stop, stopped_task_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.characterId,
          unitId,
          sourceInstanceId,
          input.targetInstanceId,
          input.forcedStop ? 1 : 0,
          input.stoppedTaskId,
          input.now,
        );
        const logRow = db.prepare(
          `SELECT id, character_id, unit_id, source_instance_id, target_instance_id, forced_stop, stopped_task_id, created_at
             FROM ${AGENT_ASSIGNMENT_LOG_TABLE} WHERE character_id = ? ORDER BY id DESC LIMIT 1`,
        ).get(input.characterId) as Record<string, unknown>;
        const character = readCharacter(db, input.characterId);
        if (!character) throw new Error('移动后角色档案读取失败');
        db.exec('COMMIT');
        return { character, sourceInstanceId, log: toLog(logRow) };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    listLogs(characterId): readonly AgentAssignmentLogRecord[] {
      ensureAgentAssignmentLogTable(db);
      const rows = db.prepare(
        `SELECT id, character_id, unit_id, source_instance_id, target_instance_id, forced_stop, stopped_task_id, created_at
           FROM ${AGENT_ASSIGNMENT_LOG_TABLE} WHERE character_id = ? ORDER BY id ASC`,
      ).all(characterId) as Array<Record<string, unknown>>;
      return rows.map(toLog);
    },
  };
}
