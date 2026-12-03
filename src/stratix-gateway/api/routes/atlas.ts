/** Atlas V0 HTTP 面：GET 只读投影；目录注册与归档走独立的注册表服务。 */

import { Router, type Request, type Response } from 'express';

import type { AtlasInstanceResult, AtlasInstanceService } from '../../../app/services/atlas-instance-service';
import type { AtlasProjectionService } from '../../../app/services/atlas-projection-service';

export interface AtlasRouteOptions {
  readonly projection: AtlasProjectionService | null;
  readonly instances: AtlasInstanceService;
}

function failureStatus(result: Extract<AtlasInstanceResult, { ok: false }>): number {
  if (result.code === 'not-found') return 404;
  if (result.code === 'forbidden' || result.code === 'capacity') return 409;
  if (result.code === 'persistence') return 500;
  return 400;
}

function sendResult(res: Response, result: AtlasInstanceResult): void {
  if (!result.ok) {
    res.status(failureStatus(result)).json({ success: false, error: result.error, code: result.code });
    return;
  }
  res.json({ success: true, data: { instance: result.instance } });
}

export function createAtlasRoutes(options: AtlasRouteOptions): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response): Promise<void> => {
    if (!options.projection) {
      res.status(503).json({ success: false, error: 'Atlas projection not attached' });
      return;
    }
    try {
      res.json({ success: true, data: await options.projection.snapshot() });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Atlas 摘要读取失败',
      });
    }
  });

  router.post('/instances', (req: Request, res: Response): void => {
    const path = (req.body as { path?: unknown } | undefined)?.path;
    if (typeof path !== 'string') {
      res.status(400).json({ success: false, error: 'path 必须是本机目录字符串', code: 'bad-path' });
      return;
    }
    sendResult(res, options.instances.register(path));
  });

  router.patch('/instances/:instanceId', (req: Request, res: Response): void => {
    const instanceId = String(req.params.instanceId ?? '');
    const archived = (req.body as { archived?: unknown } | undefined)?.archived;
    if (!instanceId || instanceId.length > 256 || typeof archived !== 'boolean') {
      res.status(400).json({ success: false, error: 'instanceId 或 archived 不合法', code: 'bad-path' });
      return;
    }
    sendResult(res, options.instances.setArchived(instanceId, archived));
  });

  return router;
}
