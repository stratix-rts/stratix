/**
 * 文件职责：**限流熔断只读读口**（`/api/rate-limit/channels`）的单测（@since task_264）。
 *
 * 输入：真 express 路由（真起 app）+ 假快照端口（不接真实 task-service）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 HTTP 层（要真走 express 的状态码与 JSON 封装）；
 *   2. 不测写端点 —— 本路由**只有读口**（熔断状态不可远程改）。
 */

import express from 'express';
import request from 'supertest';

import type { TaskRateLimitSnapshot } from '../../../../app/services/task-service';
import { createRateLimitRoutes } from '../rate-limit';

function snapshotOf(partial: Partial<TaskRateLimitSnapshot>): TaskRateLimitSnapshot {
  return {
    quotaGroups: [],
    channels: [],
    now: 1_000,
    ...partial,
  };
}

describe('限流熔断读口：/api/rate-limit/channels（task_264）', () => {
  test('服务未附着 ⇒ 503（如实说没接，不返回空列表冒充一切正常）', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/rate-limit', createRateLimitRoutes({ taskService: null }));

    const response = await request(app).get('/api/rate-limit/channels').expect(503);
    expect(response.body.success).toBe(false);
    expect(response.body.code).toBe('unavailable');
    expect(typeof response.body.error).toBe('string');
  });

  test('服务已附着 ⇒ 200 + 快照形状（now / quotaGroups / channels）', async () => {
    const snapshot = snapshotOf({
      now: 5_000_000,
      quotaGroups: [['claude-code', 'minimax']],
      channels: [
        {
          key: 'claude-code',
          kinds: ['claude-code', 'minimax'],
          view: {
            status: 'open',
            cooldownUntil: 5_000_000 + 60_000,
            observation: 'healthy',
            nextHeartbeatAt: 0,
            heartbeatFailures: 0,
            lastHeartbeatAt: 0,
            lastHeartbeatOk: null,
            unavailable: false,
            failures: 0,
            quotaFailures: 2,
            lastKind: 'quota_exhausted',
            generation: 3,
            restored: false,
          },
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.use(
      '/api/rate-limit',
      createRateLimitRoutes({ taskService: { rateLimitSnapshot: () => snapshot } })
    );

    const response = await request(app).get('/api/rate-limit/channels').expect(200);
    expect(response.body.success).toBe(true);
    const data = response.body.data;
    expect(data.now).toBe(5_000_000);
    expect(data.quotaGroups).toEqual([['claude-code', 'minimax']]);
    expect(data.channels).toHaveLength(1);
    const channel = data.channels[0];
    expect(channel.key).toBe('claude-code');
    expect(channel.kinds).toEqual(['claude-code', 'minimax']);
    expect(channel.status).toBe('open');
    expect(channel.cooldownUntil).toBe(5_060_000);
    // 剩余 = 冷却点 - 读这一刻。
    expect(channel.remainingMs).toBe(60_000);
    expect(channel.failures).toBe(0);
    expect(channel.quotaFailures).toBe(2);
    expect(channel.lastKind).toBe('quota_exhausted');
    expect(channel.generation).toBe(3);
  });

  test('没有任何通道 ⇒ channels 为空数组（不编造通道）', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/rate-limit',
      createRateLimitRoutes({
        taskService: { rateLimitSnapshot: () => snapshotOf({ now: 42 }) },
      })
    );

    const response = await request(app).get('/api/rate-limit/channels').expect(200);
    expect(response.body.data.channels).toEqual([]);
    expect(response.body.data.now).toBe(42);
  });

  test('通道从没限流过 ⇒ lastKind 为 null（不是空串、不是 transient）', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/rate-limit',
      createRateLimitRoutes({
        taskService: {
          rateLimitSnapshot: () =>
            snapshotOf({
              now: 42,
              channels: [
                {
                  key: 'claude-code',
                  kinds: ['claude-code'],
                  view: {
                    status: 'closed',
                    cooldownUntil: 0,
                    observation: 'healthy',
                    nextHeartbeatAt: 0,
                    heartbeatFailures: 0,
                    lastHeartbeatAt: 0,
                    lastHeartbeatOk: null,
                    unavailable: false,
                    failures: 0,
                    quotaFailures: 0,
                    generation: 0,
                    restored: false,
                  },
                },
              ],
            }),
        },
      })
    );

    const response = await request(app).get('/api/rate-limit/channels').expect(200);
    expect(response.body.data.channels[0].lastKind).toBeNull();
    // 冷却点为 0 ⇒ 剩余 0（不是负数）。
    expect(response.body.data.channels[0].remainingMs).toBe(0);
  });

  test('每条通道带 restored：重启后从快照恢复的 = true，本进程新建的 = false', async () => {
    const snapshot = snapshotOf({
      now: 5_000_000,
      channels: [
        {
          key: 'claude-code',
          kinds: ['claude-code', 'minimax'],
          view: {
            status: 'open',
            cooldownUntil: 5_000_000 + 60_000,
            observation: 'healthy',
            nextHeartbeatAt: 0,
            heartbeatFailures: 0,
            lastHeartbeatAt: 0,
            lastHeartbeatOk: null,
            unavailable: false,
            failures: 0,
            quotaFailures: 1,
            lastKind: 'quota_exhausted',
            generation: 1,
            restored: true,
          },
        },
        {
          key: 'kimi',
          kinds: ['kimi'],
          view: {
            status: 'open',
            cooldownUntil: 5_000_000 + 1_000,
            observation: 'healthy',
            nextHeartbeatAt: 0,
            heartbeatFailures: 0,
            lastHeartbeatAt: 0,
            lastHeartbeatOk: null,
            unavailable: false,
            failures: 1,
            quotaFailures: 0,
            lastKind: 'transient',
            generation: 1,
            restored: false,
          },
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.use(
      '/api/rate-limit',
      createRateLimitRoutes({ taskService: { rateLimitSnapshot: () => snapshot } })
    );

    const response = await request(app).get('/api/rate-limit/channels').expect(200);
    const [restored, fresh] = response.body.data.channels;
    expect(restored.restored).toBe(true);
    expect(fresh.restored).toBe(false);
    // restored 是布尔，不是字符串 / 0、1。
    expect(typeof restored.restored).toBe('boolean');
    expect(typeof fresh.restored).toBe('boolean');
  });
});
