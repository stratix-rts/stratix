/** Agent 任务读 API + task_186 自循环启动/halt；不创建或改写 core 任务相位。 */

import { Router, type Request, type Response } from 'express';

// M1-a：契约类型改从 @stratix/contracts 读（拷贝语义副本）；运行时函数仍走 app 路径。
import type {
  EvalOptimizeDriverDecision,
  EvalOptimizeLoopService,
  EvalOptimizeStartInput,
} from '@stratix/contracts';
import type { TaskResultListFilter, TaskResultService } from '@stratix/contracts';
import type { EvalOptimizeWorkerContext } from '@stratix/contracts';

import {
  evalOptimizeApprovalRejectionOf,
} from '../../../app/services/eval-optimize-loop';
import {
  parseWorkerContextRequest,
  type WorkerContextHydrator,
  type WorkerContextRequest,
} from '../../../app/services/worker-context-resolver';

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
  // task_209 R2：worker context 的服务端水合口（生产由 index.ts 用真实 store + TaskResultService 装配）。
  workerContextHydrator: WorkerContextHydrator | null = null,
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
    const hasWorkerContext = body?.workerContext !== undefined && body?.workerContext !== null;
    // task_209 R2：调用方请求只信真实 id（与可选 projectGoal）；坏形状在这里就 400（带具体原因）。
    // 调用方传入的 title/contractSummary/deliverySummary 等摘要字段被忽略 —— 摘要事实必须来自服务端水合。
    let workerContextRequest: WorkerContextRequest | null = null;
    if (hasWorkerContext) {
      try {
        workerContextRequest = parseWorkerContextRequest(body?.workerContext);
      } catch (error) {
        bad(res, error instanceof Error ? error.message : String(error));
        return;
      }
    }
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64
      || !body || typeof body.prompt !== 'string'
      || typeof body.implementerId !== 'string' || typeof body.reviewerId !== 'string'
      || !workspace || typeof workspace.cwd !== 'string' || typeof workspace.branch !== 'string'
      || typeof workspace.baseCommit !== 'string'
      || !Array.isArray(body.verificationCommands)
      || body.verificationCommands.some((command) => typeof command !== 'string')
      || numericKeys.some((key) => body[key] !== undefined && typeof body[key] !== 'number')) {
      bad(res, 'bad evaluation loop input');
      return;
    }
    try {
      const task = await service.get(taskId);
      if (!task) {
        res.status(404).json({ success: false, error: 'task not found', code: 'not-found' });
        return;
      }
      // task_209 R2：在 start 之前按真实 id 服务端水合父/兄摘要 —— 父 mission 缺失、兄弟缺失或
      // 未完成（WorkerContextHydrationError）落到下方 catch 显式 400，实现器不会启动；
      // 水合产物交给 loop.start 归一（白名单 + 截断的唯一关口），再进 state 与实现者 prompt。
      let workerContext: EvalOptimizeWorkerContext | null = null;
      if (workerContextRequest) {
        if (!workerContextHydrator) {
          res.status(503).json({ success: false, error: 'worker context hydrator not attached', code: 'unavailable' });
          return;
        }
        workerContext = await workerContextHydrator.hydrate(workerContextRequest);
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
        ...(workerContext ? { workerContext } : {}),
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
    // 审查改造①：可选 headCommit —— 副驾声明「我批的是哪个 commit」；给了就必须是字符串。
    if (!/^[A-Za-z0-9_-]+$/.test(taskId) || taskId.length > 64 || !body
      || typeof body.driverId !== 'string' || typeof body.summary !== 'string'
      || !['continue', 'rework', 'abort', 'approve_merge'].includes(String(body.decision))
      || (body.headCommit !== undefined && body.headCommit !== null && typeof body.headCommit !== 'string')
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
        ...(typeof body.headCommit === 'string' ? { headCommit: body.headCommit } : {}),
      };
      const state = await evaluationLoops.decideForTask(taskId, decision);
      if (!state) {
        res.status(404).json({ success: false, error: 'evaluation loop not found', code: 'not-found' });
        return;
      }
      res.json({ success: true, data: state });
    } catch (error) {
      // 审查改造①：审批绑定拒绝用结构化字段给（code / expectedCommit / actualCommit），不靠截断字符串。
      const rejection = evalOptimizeApprovalRejectionOf(error);
      if (rejection) {
        res.status(409).json({
          success: false,
          error: error instanceof Error ? error.message : String(error),
          code: rejection.code,
          expectedCommit: rejection.expectedCommit,
          actualCommit: rejection.actualCommit,
        });
        return;
      }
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
