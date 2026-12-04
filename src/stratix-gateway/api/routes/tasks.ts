/** Agent 任务读 API：结果信封、keyset 批量视图与终态长等待；不创建任务。 */

import { Router, type Request, type Response } from 'express';

import type { TaskResultListFilter, TaskResultService } from '../../../app/services/task-result';

export const DEFAULT_TASK_WAIT_TIMEOUT_MS = 30_000;
export const MAX_TASK_WAIT_TIMEOUT_MS = 60_000;

function bad(res: Response, error: string): void {
  res.status(400).json({ success: false, error, code: 'bad-request' });
}

function integerQuery(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

export function createTaskResultRoutes(service: TaskResultService | null): Router {
  const router = Router();

  router.get('/:id/result', async (req: Request, res: Response): Promise<void> => {
    if (!service) {
      res.status(503).json({ success: false, error: 'task result service not attached', code: 'unavailable' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64) {
      bad(res, 'bad task id');
      return;
    }
    try {
      const result = await service.get(taskId);
      if (!result) {
        res.status(404).json({ success: false, error: 'task not found', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: result });
    } catch (error) {
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/:id/wait', async (req: Request, res: Response): Promise<void> => {
    if (!service) {
      res.status(503).json({ success: false, error: 'task result service not attached', code: 'unavailable' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    const timeout = integerQuery(req.query.timeout, DEFAULT_TASK_WAIT_TIMEOUT_MS, 0, MAX_TASK_WAIT_TIMEOUT_MS);
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64 || timeout === null) {
      bad(res, 'bad task id or timeout');
      return;
    }
    try {
      const waited = await service.wait(taskId, timeout);
      if (!waited) {
        res.status(404).json({ success: false, error: 'task not found', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: waited });
    } catch (error) {
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/', async (req: Request, res: Response): Promise<void> => {
    if (!service) {
      res.status(503).json({ success: false, error: 'task result service not attached', code: 'unavailable' });
      return;
    }
    const view = req.query.view === undefined ? 'active' : String(req.query.view);
    if (view !== 'active' && view !== 'done' && view !== 'failed') {
      bad(res, 'view must be active, done or failed');
      return;
    }
    const instanceId = req.query.instance === undefined ? undefined : String(req.query.instance);
    if (instanceId !== undefined && (instanceId.length === 0 || instanceId.length > 200)) {
      bad(res, 'bad instance');
      return;
    }
    const driver = req.query.driver === undefined ? undefined : String(req.query.driver);
    if (driver !== undefined && (driver.length === 0 || driver.length > 100)) {
      bad(res, 'bad driver');
      return;
    }
    const limit = integerQuery(req.query.limit, 20, 1, 100);
    if (limit === null || (req.query.cursor !== undefined && typeof req.query.cursor !== 'string')) {
      bad(res, 'bad limit or cursor');
      return;
    }
    const filter: TaskResultListFilter = {
      view,
      limit,
      ...(instanceId !== undefined ? { instanceId } : {}),
      ...(driver !== undefined ? { driver } : {}),
      ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
    };
    try {
      res.json({ success: true, data: await service.list(filter) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'bad cursor') {
        bad(res, message);
        return;
      }
      res.status(500).json({ success: false, error: message });
    }
  });

  return router;
}

export default createTaskResultRoutes;
