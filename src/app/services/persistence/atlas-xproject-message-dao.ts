/** Atlas 跨项目消息 SQLite 信箱（task_175）：正文可审计，投递只追加回执字段。 */

import type { AtlasCrossProjectMessage } from '../../../core/project/atlas-collaboration';
import type {
  AtlasCrossProjectMessageStore,
  AtlasNewCrossProjectMessage,
} from '../atlas-xproject-message-store';

import type { SqliteDatabaseLike } from './game-save-dao';

export const ATLAS_XPROJECT_MESSAGE_TABLE = 'atlas_xproject_messages';

export function ensureAtlasCrossProjectMessageTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${ATLAS_XPROJECT_MESSAGE_TABLE} (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind = 'xproject'),
      source_instance_id TEXT NOT NULL,
      target_instance_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      artifact_path TEXT,
      created_at INTEGER NOT NULL,
      delivered_at INTEGER,
      delivered_task_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_atlas_xproject_messages_target
      ON ${ATLAS_XPROJECT_MESSAGE_TABLE}(target_instance_id, created_at DESC, id DESC);
  `);
}

function toMessage(row: Record<string, unknown>): AtlasCrossProjectMessage {
  if (row.kind !== 'xproject') throw new Error('信箱中存在非 xproject 消息');
  return Object.freeze({
    id: String(row.id),
    kind: 'xproject',
    sourceInstanceId: String(row.source_instance_id),
    targetInstanceId: String(row.target_instance_id),
    subject: String(row.subject),
    body: String(row.body),
    artifactPath: row.artifact_path == null ? null : String(row.artifact_path),
    createdAt: Number(row.created_at),
    deliveredAt: row.delivered_at == null ? null : Number(row.delivered_at),
    deliveredTaskId: row.delivered_task_id == null ? null : String(row.delivered_task_id),
  });
}

function getRow(db: SqliteDatabaseLike, messageId: string): AtlasCrossProjectMessage | null {
  const row = db.prepare(`
    SELECT id, kind, source_instance_id, target_instance_id, subject, body, artifact_path,
           created_at, delivered_at, delivered_task_id
      FROM ${ATLAS_XPROJECT_MESSAGE_TABLE} WHERE id = ?
  `).get(messageId) as Record<string, unknown> | undefined;
  return row ? toMessage(row) : null;
}

export function createSqliteAtlasCrossProjectMessageStore(
  db: SqliteDatabaseLike,
): AtlasCrossProjectMessageStore {
  return {
    append(input: AtlasNewCrossProjectMessage): AtlasCrossProjectMessage {
      ensureAtlasCrossProjectMessageTable(db);
      db.prepare(`
        INSERT INTO ${ATLAS_XPROJECT_MESSAGE_TABLE}
          (id, kind, source_instance_id, target_instance_id, subject, body, artifact_path,
           created_at, delivered_at, delivered_task_id)
        VALUES (?, 'xproject', ?, ?, ?, ?, ?, ?, NULL, NULL)
      `).run(
        input.id,
        input.sourceInstanceId,
        input.targetInstanceId,
        input.subject,
        input.body,
        input.artifactPath ?? null,
        input.createdAt,
      );
      const message = getRow(db, input.id);
      if (!message) throw new Error('跨项目消息写入后不可读');
      return message;
    },

    get(messageId): AtlasCrossProjectMessage | null {
      ensureAtlasCrossProjectMessageTable(db);
      return getRow(db, messageId);
    },

    listByTarget(targetInstanceId, limit = 100): readonly AtlasCrossProjectMessage[] {
      ensureAtlasCrossProjectMessageTable(db);
      if (!Number.isInteger(limit) || limit <= 0) return [];
      const rows = db.prepare(`
        SELECT id, kind, source_instance_id, target_instance_id, subject, body, artifact_path,
               created_at, delivered_at, delivered_task_id
          FROM ${ATLAS_XPROJECT_MESSAGE_TABLE}
         WHERE target_instance_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?
      `).all(targetInstanceId, Math.min(limit, 200)) as Array<Record<string, unknown>>;
      return rows.map(toMessage);
    },

    markDelivered(messageId, taskId, deliveredAt): AtlasCrossProjectMessage | null {
      ensureAtlasCrossProjectMessageTable(db);
      db.prepare(`
        UPDATE ${ATLAS_XPROJECT_MESSAGE_TABLE}
           SET delivered_at = ?, delivered_task_id = ?
         WHERE id = ? AND delivered_task_id IS NULL
      `).run(deliveredAt, taskId, messageId);
      return getRow(db, messageId);
    },
  };
}
