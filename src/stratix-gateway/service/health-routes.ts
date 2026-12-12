import { Router } from 'express';

export interface HealthRoutesOptions {
  readonly isBooted: () => boolean;
}

export function createHealthRoutes(options: HealthRoutesOptions): Router {
  const router = Router();

  router.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      booted: options.isBooted(),
      timestamp: Date.now(),
    });
  });

  return router;
}
