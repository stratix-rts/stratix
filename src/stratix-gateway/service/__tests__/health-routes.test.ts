import express from 'express';
import request from 'supertest';

import { createHealthRoutes } from '../health-routes';
import type { AdapterEndpointHealthSnapshot } from '../../../app/services/cli-transport/dsh-endpoint';

describe('GET /api/health', () => {
  it.each(['health-first', 'health-last'] as const)(
    '装配顺序=%s 时无需数据库或业务服务即可返回 200，并反映 boot 状态',
    async (order) => {
      const app = express();
      let booted = false;
      const mountHealth = (): void => {
        app.use(createHealthRoutes({ isBooted: () => booted }));
      };
      const mountBusinessRoutes = (): void => {
        app.use('/api/storage', express.Router().get('/probe', (_req, res) => {
          res.json({ available: true });
        }));
      };

      if (order === 'health-first') mountHealth();
      mountBusinessRoutes();
      if (order === 'health-last') mountHealth();

      const beforeBoot = await request(app).get('/api/health');
      expect(beforeBoot.status).toBe(200);
      expect(beforeBoot.body).toMatchObject({ status: 'ok', booted: false });

      booted = true;
      const afterBoot = await request(app).get('/api/health');
      expect(afterBoot.status).toBe(200);
      expect(afterBoot.body).toMatchObject({ status: 'ok', booted: true });
    },
  );
});

describe('GET /api/health：adapters 端点配置态段（@since task_1798214428791_27）', () => {
  /** 哨兵串：health 载荷里不许出现它（配置串里可能混着密钥）。 */
  const SENTINEL = 'sk-SENTINEL-DO-NOT-LOG';

  test('取值器缺席 ⇒ 响应不带 adapters 键（按缺席如实呈现，不编数）', async () => {
    const app = express();
    app.use(createHealthRoutes({ isBooted: () => true }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('adapters');
  });

  test('取值器在场但无登记 ⇒ adapters 如实为空对象（不编数）', async () => {
    const app = express();
    app.use(createHealthRoutes({ isBooted: () => true, adapters: () => undefined }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.adapters).toEqual({});
  });

  test('有 dsh 端点登记 ⇒ 原样透传（invalid + 稳定原因码），不掺任何值', async () => {
    const snapshot: AdapterEndpointHealthSnapshot = {
      dsh: { endpoint: { status: 'invalid', reason: 'not_object' } },
    };
    const app = express();
    app.use(createHealthRoutes({ isBooted: () => true, adapters: () => snapshot }));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.adapters).toEqual({
      dsh: { endpoint: { status: 'invalid', reason: 'not_object' } },
    });
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
  });

  test('解析健康 ⇒ dsh.endpoint.status = ok，不带原因码键', async () => {
    const app = express();
    app.use(createHealthRoutes({
      isBooted: () => true,
      adapters: () => ({ dsh: { endpoint: { status: 'ok' } } }),
    }));
    const res = await request(app).get('/api/health');
    expect(res.body.adapters).toEqual({ dsh: { endpoint: { status: 'ok' } } });
    expect('reason' in (res.body.adapters as { dsh: { endpoint: Record<string, unknown> } }).dsh.endpoint).toBe(false);
  });
});
