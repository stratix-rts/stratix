/**
 * 文件职责：副驾事件只读读口（`GET /api/copilot-events`，SAC D11 ③ / E15）的路由单测。
 * 输入：真 express 路由（真起 app）+ 假档案（list 回给定面、file 只自证路径）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 HTTP 层（要真走 express 的状态码与 JSON 封装）；
 *   2. 不测写端点 —— 本路由**只有读口**（追加在 goal-service / 泵的出口）。
 */

import express from 'express';
import request from 'supertest';

import type { CopilotEventPacket } from '../../../../core/needs-you/event-packet';
import { COPILOT_EVENTS_DEFAULT_LIMIT } from '../../../../core/needs-you/event-packet';
import type { CopilotEventsArchive } from '../../../../app/services/persistence/copilot-events-archive-node';
import { createCopilotEventsRoutes } from '../copilot-events';

/** 假档案：list 回给定面并记录 limit。 */
function stubArchive(options: {
  result?: { readonly packets: readonly CopilotEventPacket[]; readonly skipped: number };
  error?: Error;
} = {}): CopilotEventsArchive & { readonly limits: number[] } {
  const limits: number[] = [];
  const result = options.result ?? { packets: [], skipped: 0 };
  return {
    limits,
    file: '/data/copilot-events.jsonl',
    append: async () => undefined,
    list: async (limit?: number) => {
      limits.push(limit ?? COPILOT_EVENTS_DEFAULT_LIMIT);
      if (options.error) throw options.error;
      return result;
    },
  };
}

describe('GET /api/copilot-events（SAC D11 ③ / E15）', () => {
  test('档案未附着 ⇒ 503（如实说没接，不返回空列表冒充「没有事件」）', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/copilot-events', createCopilotEventsRoutes({ archive: null }));

    const response = await request(app).get('/api/copilot-events').expect(503);
    expect(response.body.success).toBe(false);
    expect(response.body.code).toBe('unavailable');
    expect(typeof response.body.error).toBe('string');
  });

  test('已附着 ⇒ 200 + {events, skipped, limit}；limit 缺省 50', async () => {
    const packets = [{ kind: 'goal_accepted', seq: 1 }] as unknown as CopilotEventPacket[];
    const archive = stubArchive({ result: { packets, skipped: 2 } });
    const app = express();
    app.use(express.json());
    app.use('/api/copilot-events', createCopilotEventsRoutes({ archive }));

    const response = await request(app).get('/api/copilot-events').expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toEqual({ events: packets, skipped: 2, limit: COPILOT_EVENTS_DEFAULT_LIMIT });
    expect(archive.limits).toEqual([COPILOT_EVENTS_DEFAULT_LIMIT]);
  });

  test.each([
    ['?limit=10', 10],
    ['?limit=500', 500],
    ['?limit=99999', 500], // 上限 = 档案容量（要更多就整档自读）。
    ['?limit=abc', COPILOT_EVENTS_DEFAULT_LIMIT], // 非整数按缺省。
    ['?limit=-3', COPILOT_EVENTS_DEFAULT_LIMIT],
    ['?limit=0', COPILOT_EVENTS_DEFAULT_LIMIT],
    ['?limit=1.5', COPILOT_EVENTS_DEFAULT_LIMIT],
    ['?limit=', COPILOT_EVENTS_DEFAULT_LIMIT],
  ])('limit query %s ⇒ 传给档案 %p', async (query, expected) => {
    const archive = stubArchive();
    const app = express();
    app.use(express.json());
    app.use('/api/copilot-events', createCopilotEventsRoutes({ archive }));
    await request(app).get(`/api/copilot-events${query}`).expect(200);
    expect(archive.limits).toEqual([expected]);
  });

  test('档案读炸了 ⇒ 500 internal-error（错误原文带回，不冒充空列表）', async () => {
    const archive = stubArchive({ error: new Error('盘没了') });
    const app = express();
    app.use(express.json());
    app.use('/api/copilot-events', createCopilotEventsRoutes({ archive }));

    const response = await request(app).get('/api/copilot-events').expect(500);
    expect(response.body.success).toBe(false);
    expect(response.body.code).toBe('internal-error');
    expect(response.body.error).toContain('盘没了');
  });
});
