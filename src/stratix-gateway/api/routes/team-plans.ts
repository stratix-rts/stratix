/** TeamPlan 草稿 API + 经真实 core / evaluation 服务的显式执行入口。 */

import { Router, type Request, type Response } from 'express';

import type { TeamPlanService } from '@stratix/contracts';

import {
  MAX_TEAM_PLAN_RESPONSE_BYTES,
  TeamPlanError,
} from '../../../app/services/team-plan';
// M1-a：TeamPlanError 的运行时标识（instanceof）由 app service 持有；接口类型走 contracts。
import {
  TeamPlanExecutionError,
  type TeamPlanExecutionService,
} from '../../../app/services/team-plan-execution';

/** 允许的请求字段词表：未知字段一律拒绝（不静默丢弃）。 */
const ALLOWED_FIELDS = new Set(['goal', 'instanceId', 'leadCharacterId', 'reviewerCharacterId', 'verificationCommands']);

function bad(res: Response, error: string): void {
  res.status(400).json({ success: false, error, code: 'bad-request' });
}

/** 请求体粗校验：形状/类型在这里拒（400 bad-request），领域拒绝交给 service 的结构化错误。 */
function parseCreateBody(req: Request): { readonly error: string } | { readonly body: Record<string, unknown> } {
  const body = req.body as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'request body must be a JSON object' };
  }
  const record = body as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !ALLOWED_FIELDS.has(key));
  if (unknown.length > 0) {
    return { error: `unknown field(s): ${unknown.sort().join(', ')}` };
  }
  if (typeof record.goal !== 'string' || typeof record.instanceId !== 'string'
    || typeof record.leadCharacterId !== 'string') {
    return { error: 'goal, instanceId and leadCharacterId are required strings' };
  }
  if (record.reviewerCharacterId !== undefined && typeof record.reviewerCharacterId !== 'string') {
    return { error: 'reviewerCharacterId must be a string when present' };
  }
  // 真实验证命令必填（LRA 纪律「缺真实验证必须拒绝」）：缺失在这里就 400，
  // 空列表 / 全空白条目交给 service 的 missing-verification-commands 结构化拒绝。
  if (!Array.isArray(record.verificationCommands)
    || record.verificationCommands.some((command) => typeof command !== 'string')) {
    return { error: 'verificationCommands is a required array of strings' };
  }
  return { body: record };
}

const ALLOWED_EXECUTE_FIELDS = new Set(['confirmed', 'instanceId', 'driverId', 'idempotencyKey', 'allowedPaths']);

export function createTeamPlanRoutes(
  service: TeamPlanService | null,
  execution: TeamPlanExecutionService | null = null,
): Router {
  const router = Router();

  // POST /api/team-plans —— 只生成草稿计划（不派发任何 core 命令；生成 ≠ 开工）。
  router.post('/', (req: Request, res: Response): void => {
    if (!service) {
      res.status(503).json({ success: false, error: 'team plan service not attached', code: 'unavailable' });
      return;
    }
    const parsed = parseCreateBody(req);
    if ('error' in parsed) {
      bad(res, parsed.error);
      return;
    }
    const body = parsed.body;
    try {
      const plan = service.create({
        goal: body.goal as string,
        instanceId: body.instanceId as string,
        leadCharacterId: body.leadCharacterId as string,
        ...(body.reviewerCharacterId !== undefined ? { reviewerCharacterId: body.reviewerCharacterId as string } : {}),
        verificationCommands: body.verificationCommands as readonly string[],
      });
      // 防御性正文闸门：计划有界构造，正常远低于上限；超限按内部错误如实报，不截断合同。
      const serialized = JSON.stringify(plan);
      if (serialized.length > MAX_TEAM_PLAN_RESPONSE_BYTES) {
        res.status(500).json({
          success: false,
          error: 'generated plan exceeds response size bound',
          code: 'internal-error',
        });
        return;
      }
      res.status(200).json({ success: true, data: plan });
    } catch (error) {
      if (error instanceof TeamPlanError) {
        res.status(400).json({ success: false, error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.post('/:id/execute', async (req: Request, res: Response): Promise<void> => {
    if (!service || !execution) {
      res.status(503).json({ success: false, error: 'team plan execution service not attached', code: 'unavailable' });
      return;
    }
    const planId = String(req.params.id ?? '');
    const body = req.body as unknown;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(planId) || !body || typeof body !== 'object' || Array.isArray(body)) {
      bad(res, 'bad plan id or request body');
      return;
    }
    const record = body as Record<string, unknown>;
    const unknown = Object.keys(record).filter((key) => !ALLOWED_EXECUTE_FIELDS.has(key));
    if (unknown.length > 0) {
      bad(res, `unknown field(s): ${unknown.sort().join(', ')}`);
      return;
    }
    if (record.confirmed !== true || typeof record.instanceId !== 'string'
      || typeof record.driverId !== 'string' || typeof record.idempotencyKey !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(record.idempotencyKey)
      || !Array.isArray(record.allowedPaths)
      || record.allowedPaths.some((path) => typeof path !== 'string')) {
      bad(res, 'confirmed=true, instanceId, driverId, a bounded idempotencyKey and string[] allowedPaths are required');
      return;
    }
    try {
      const result = await execution.execute(planId, {
        confirmed: true,
        instanceId: record.instanceId,
        driverId: record.driverId,
        idempotencyKey: record.idempotencyKey,
        allowedPaths: record.allowedPaths,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof TeamPlanExecutionError) {
        const status = error.code === 'not-found' ? 404
          : error.code === 'execution-in-progress' || error.code === 'idempotency-key-conflict'
            || error.code === 'write-scope-conflict' ? 409 : 400;
        res.status(status).json({ success: false, error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  // GET /api/team-plans/:id —— 读回同一份草稿计划（未找到 404，不编造）。
  router.get('/:id', (req: Request, res: Response): void => {
    if (!service) {
      res.status(503).json({ success: false, error: 'team plan service not attached', code: 'unavailable' });
      return;
    }
    const planId = String(req.params.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(planId)) {
      bad(res, 'bad plan id');
      return;
    }
    const plan = service.get(planId);
    if (!plan) {
      res.status(404).json({ success: false, error: 'team plan not found', code: 'not-found' });
      return;
    }
    res.json({ success: true, data: plan });
  });

  return router;
}

export default createTeamPlanRoutes;
