/** Agent 任务读 API + task_186 自循环启动/halt；不创建或改写 core 任务相位。 */

import { Router, type Request, type Response } from 'express';

import type {
  EvalOptimizeDriverDecision,
  EvalOptimizeLoopService,
  EvalOptimizeStartInput,
} from '../../../app/services/eval-optimize-loop';
import type { TaskResultListFilter, TaskResultService } from '../../../app/services/task-result';
import { isWorkerContextShape } from '../../../app/services/worker-context';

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

export function createTaskResultRoutes(
  service: TaskResultService | null,
  evaluationLoops: Pick<EvalOptimizeLoopService, 'start' | 'decideForTask' | 'haltForTask'> | null = null,
): Router {
  const router = Router();

  router.post('/:id/evaluation', async (req: Request, res: Response): Promise<void> => {
    if (!service || !evaluationLoops) {
      res.status(503).json({ success: false, error: 'evaluation loop service not attached', code: 'unavailable' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    const body = req.body as Partial<EvalOptimizeStartInput> | null;
    const workspace = body?.workspace;
    const numericKeys = ['maxAttempts', 'timeoutMs', 'maxOutputEvents', 'maxCostUnits'] as const;
    // task_209：可选 workerContext 必须形状合法才透传，坏形状直接 400 —— 不能只在类型里添加后被路由丢弃。
    const hasWorkerContext = body?.workerContext !== undefined && body?.workerContext !== null;
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64
      || !body || typeof body.prompt !== 'string'
      || typeof body.implementerId !== 'string' || typeof body.reviewerId !== 'string'
      || !workspace || typeof workspace.cwd !== 'string' || typeof workspace.branch !== 'string'
      || typeof workspace.baseCommit !== 'string'
      || !Array.isArray(body.verificationCommands)
      || body.verificationCommands.some((command) => typeof command !== 'string')
      || numericKeys.some((key) => body[key] !== undefined && typeof body[key] !== 'number')
      || (hasWorkerContext && !isWorkerContextShape(body.workerContext))) {
      bad(res, 'bad evaluation loop input');
      return;
    }
    try {
      const task = await service.get(taskId);
      if (!task) {
        res.status(404).json({ success: false, error: 'task not found', code: 'not-found' });
        return;
      }
      const input: EvalOptimizeStartInput = {
        taskId,
        ...(task.instanceId ? { instanceId: task.instanceId } : {}),
        prompt: body.prompt!,
        implementerId: body.implementerId!,
        reviewerId: body.reviewerId!,
        workspace: { cwd: workspace.cwd, branch: workspace.branch, baseCommit: workspace.baseCommit },
        verificationCommands: body.verificationCommands!,
        ...(body.maxAttempts !== undefined ? { maxAttempts: body.maxAttempts } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.maxOutputEvents !== undefined ? { maxOutputEvents: body.maxOutputEvents } : {}),
        ...(body.maxCostUnits !== undefined ? { maxCostUnits: body.maxCostUnits } : {}),
        ...(hasWorkerContext ? { workerContext: body.workerContext } : {}),
      };
      res.json({ success: true, data: await evaluationLoops.start(input) });
    } catch (error) {
      bad(res, error instanceof Error ? error.message : String(error));
    }
  });

  router.post('/:id/evaluation/confirmation', async (req: Request, res: Response): Promise<void> => {
    if (!evaluationLoops) {
      res.status(503).json({ success: false, error: 'evaluation loop service not attached', code: 'unavailable' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    const body = req.body as Partial<EvalOptimizeDriverDecision> | null;
    const numericKeys = ['additionalAttempts', 'additionalOutputEvents', 'additionalCostUnits'] as const;
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64 || !body
      || typeof body.driverId !== 'string' || typeof body.summary !== 'string'
      || !['continue', 'rework', 'abort', 'approve_merge'].includes(String(body.decision))
      || numericKeys.some((key) => body[key] !== undefined && typeof body[key] !== 'number')) {
      bad(res, 'bad evaluation driver decision');
      return;
    }
    try {
      const decision: EvalOptimizeDriverDecision = {
        driverId: body.driverId!,
        decision: body.decision!,
        summary: body.summary!,
        ...(body.additionalAttempts !== undefined ? { additionalAttempts: body.additionalAttempts } : {}),
        ...(body.additionalOutputEvents !== undefined ? { additionalOutputEvents: body.additionalOutputEvents } : {}),
        ...(body.additionalCostUnits !== undefined ? { additionalCostUnits: body.additionalCostUnits } : {}),
      };
      const state = await evaluationLoops.decideForTask(taskId, decision);
      if (!state) {
        res.status(404).json({ success: false, error: 'evaluation loop not found', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: state });
    } catch (error) {
      bad(res, error instanceof Error ? error.message : String(error));
    }
  });

  router.post('/:id/evaluation/halt', (req: Request, res: Response): void => {
    if (!evaluationLoops) {
      res.status(503).json({ success: false, error: 'evaluation loop service not attached', code: 'unavailable' });
      return;
    }
    const taskId = String(req.params.id ?? '');
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64) {
      bad(res, 'bad task id');
      return;
    }
    try {
      const state = evaluationLoops.haltForTask(taskId);
      if (!state) {
        res.status(404).json({ success: false, error: 'evaluation loop not found', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: state });
    } catch (error) {
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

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
