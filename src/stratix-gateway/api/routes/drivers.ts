/** 项目驱动者读面与显式切换；派单本身仍只走 core/MCP，不在此路由创建任务。 */

import { Router, type Request, type Response } from 'express';

import type { TaskDriverService } from '../../../app/services/task-driver';

export function createDriverRoutes(drivers: TaskDriverService | null): Router {
  const router = Router();

  router.get('/', (req: Request, res: Response): void => {
    if (!drivers) {
      res.status(503).json({ success: false, error: 'driver service not attached', code: 'unavailable' });
      return;
    }
    const instanceId = req.query.instance === undefined ? null : String(req.query.instance);
    if (instanceId !== null && (!instanceId || instanceId.length > 200)) {
      res.status(400).json({ success: false, error: 'bad instance', code: 'bad-request' });
      return;
    }
    res.json({
      success: true,
      data: instanceId === null
        ? drivers.list()
        : drivers.list().filter((state) => state.instanceId === instanceId),
    });
  });

  router.get('/:instanceId', (req: Request, res: Response): void => {
    if (!drivers) {
      res.status(503).json({ success: false, error: 'driver service not attached', code: 'unavailable' });
      return;
    }
    try {
      res.json({ success: true, data: drivers.get(String(req.params.instanceId ?? '')) });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : String(error), code: 'bad-request' });
    }
  });

  router.put('/:instanceId', (req: Request, res: Response): void => {
    if (!drivers) {
      res.status(503).json({ success: false, error: 'driver service not attached', code: 'unavailable' });
      return;
    }
    const driver = (req.body as { driver?: unknown } | undefined)?.driver;
    if (typeof driver !== 'string') {
      res.status(400).json({ success: false, error: 'driver 必须是非空字符串', code: 'bad-request' });
      return;
    }
    try {
      // claim 即显式切换；同项目 Map 中始终只有一条当前驱动者记录。
      res.json({ success: true, data: drivers.claim(String(req.params.instanceId ?? ''), driver) });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : String(error), code: 'bad-request' });
    }
  });

  return router;
}

export default createDriverRoutes;
