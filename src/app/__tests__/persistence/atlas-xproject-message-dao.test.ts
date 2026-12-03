import fs from 'fs';
import os from 'os';
import path from 'path';

import { Database } from '../../../stratix-database/sqlite-adapter';
import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import {
  ATLAS_XPROJECT_MESSAGE_TABLE,
  createSqliteAtlasCrossProjectMessageStore,
} from '../../services/persistence/atlas-xproject-message-dao';

describe('Atlas xproject SQLite 信箱', () => {
  it('结构化消息按目标查询，正文与投递回执跨重开保留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-xproject-db-'));
    const file = path.join(dir, 'world.sqlite');
    let db = new Database(file);
    try {
      await db.initialize();
      const store = createSqliteAtlasCrossProjectMessageStore(db as unknown as SqliteDatabaseLike);
      store.append({
        id: 'message_beta', sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta',
        subject: '联调', body: '只传这封信', artifactPath: 'artifacts/api.patch', createdAt: 10,
      });
      store.append({
        id: 'message_alpha', sourceInstanceId: 'wsp_beta', targetInstanceId: 'wsp_alpha',
        subject: '回复', body: '另一封信', artifactPath: null, createdAt: 11,
      });
      expect(store.listByTarget('wsp_beta').map((message) => message.id)).toEqual(['message_beta']);
      expect(store.markDelivered('message_beta', 'task_beta', 20)).toMatchObject({
        kind: 'xproject', deliveredTaskId: 'task_beta', deliveredAt: 20,
      });
      const row = db.prepare(
        `SELECT kind, body FROM ${ATLAS_XPROJECT_MESSAGE_TABLE} WHERE id = ?`,
      ).get('message_beta');
      expect(row).toEqual({ kind: 'xproject', body: '只传这封信' });
      db.close();

      db = new Database(file);
      await db.initialize();
      const reopened = createSqliteAtlasCrossProjectMessageStore(db as unknown as SqliteDatabaseLike);
      expect(reopened.get('message_beta')).toMatchObject({
        sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta', subject: '联调',
        body: '只传这封信', artifactPath: 'artifacts/api.patch',
        deliveredTaskId: 'task_beta', deliveredAt: 20,
      });
      expect(reopened.listByTarget('wsp_alpha').map((message) => message.id)).toEqual(['message_alpha']);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
