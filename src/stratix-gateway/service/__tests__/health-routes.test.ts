import express from 'express';
import request from 'supertest';

import { createHealthRoutes } from '../health-routes';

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
